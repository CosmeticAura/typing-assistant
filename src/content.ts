import type { PlasmoCSConfig } from "plasmo";

export const config: PlasmoCSConfig = {
  matches: ["<all_urls>"],
  all_frames: true,
  run_at: "document_idle"
};

import {
  type TypingMessage,
  type TypingResponse,
  DEFAULT_SETTINGS,
  type TypingSettings,
  type FrameMessage,
  type TypingStatus
} from "./types";
import { VERSION } from "~/lib/version";
import { endsWithTypedText, isResumeTextCompatible, normalizeResumeText, settingsForResume } from "~/lib/resume";
import { parseFormatting, type ColorKind, type FormatKind } from "~/lib/formatting";
import { getNearbyTypo } from "~/lib/typos";
import { selectHarness } from "~/lib/harness/registry";
import { readEditableContent } from "~/lib/harness/default";
import { DIAGNOSTIC_METHODS } from "~/lib/harness/docs";
import type { Harness } from "~/lib/harness/types";
import { readWordContent } from "~/lib/harness/word";
import {
  DEFAULT_HOTKEY,
  DEFAULT_OVERRIDE_HOTKEY,
  HOTKEY_STORAGE_KEY,
  isHotkey,
  matchesHotkey,
  OVERRIDE_HOTKEY_STORAGE_KEY
} from "~/lib/hotkey";

interface RunState {
  cancelled: boolean;
  activeTypingMs: number;
  nextBreakThresholdMs?: number;
  /** Typing time since the last long break, and when the next one is due. */
  longTypingMs?: number;
  nextLongBreakMs?: number;
  onSettled?: (result: { ok: boolean; error?: string }) => void;
  /**
   * True only when a newer run took over (Start/Resume/diagnostics), as opposed
   * to a plain Stop: a superseded run winding down must not resurrect stale
   * state or overwrite its successor's status.
   */
  superseded?: boolean;
  /**
   * Resolved when the run's async body fully exits, so stopTyping can await the
   * unwind — in-flight verified insertion included — before reporting status.
   */
  haltPromise: Promise<void>;
  /**
   * Temporary characters this run inserted but has not deleted yet: a typo
   * awaiting correction or a false-start word mid-detour. They sit AFTER the
   * committed prefix, so Stop must save them for Resume to delete first.
   */
  strayChars: number;
  /** Resolves any pending wait() timer immediately so stopTyping doesn't block. */
  cancelWait?: () => void;
  /** Override keystrokes mode: real key presses not yet turned into characters. */
  overrideKeys?: boolean;
  /** Set once a character landed; from then on clicks and selection in the page are blocked. */
  wrote?: boolean;
  keyQueue: OverrideKey[];
  keyWaiter?: (key: OverrideKey | null) => void;
  /** The live settings object the loop reads, so SET_MODE can flip Bot and Override mid-run. */
  settings?: TypingSettings;
}

/**
 * Everything needed to continue a stopped run at its last verified position.
 * Lives only in the content script's memory: a resume point belongs to one page
 * and one caret, so navigation or extension reload invalidates it by dropping
 * this module entirely — no storage persistence.
 */
interface ResumeState {
  /**
   * Settings captured at Stop. `text` is the resume-position identity.
   * Typing knobs are only a fallback for a resume that arrives without a
   * payload — the popup's current knobs replace them when present.
   */
  settings: TypingSettings;
  /**
   * Number of verified characters committed before the stop: every loop index
   * below this provably landed (insertion is verified before the index moves).
   */
  nextIndex: number;
  /** Temporary typo/detour characters a cancelled correction left behind. */
  strayChars: number;
  /** Harness id at capture time; Resume refuses to continue under another. */
  harnessId: string;
  /** Where the run began (the Start at slider), so only text[startIndex, nextIndex) is ours. */
  startIndex: number;
}


let activeRun: RunState | null = null;
let resumeState: ResumeState | null = null;
let releaseLock: (() => void) | null = null;
let currentStatus: TypingStatus = {
  running: false,
  detail: "Idle. Click where you want the text to start, then press Start."
};

const TYPING_MESSAGE_TYPES = new Set([
  "GET_STATUS",
  "STOP_TYPING",
  "RESUME_TYPING",
  "RUN_DIAGNOSTICS",
  "START_TYPING",
  "RESTART_TYPING",
  "SET_MODE"
]);

function isTypingMessage(message: unknown): message is TypingMessage {
  if (!message || typeof message !== "object" || !("type" in message)) {
    return false;
  }
  const type = (message as { type: unknown }).type;
  return typeof type === "string" && TYPING_MESSAGE_TYPES.has(type);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Frame-targeting messages (GET_TARGET_FRAME, EDITABLE_FOCUSED) are for the
  // service worker. Responding here would steal that reply — Chrome keeps the
  // first sendResponse — and the popup would think no editor was focused.
  if (!isTypingMessage(message)) {
    return;
  }

  void handleMessage(message)
    .then(sendResponse)
    .catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : "Typing failed.";
      sendResponse({ ok: false, status: getStatus(), error: detail });
    });
  return true;
});

// ---- Frame targeting: tell the SW when this frame owns an editable ----
// With all_frames injection there are many content scripts per tab; the popup
// asks the SW which frame to type into, so each frame must report its target.

function reportEditableFocus() {
  void chrome.runtime.sendMessage({ type: "EDITABLE_FOCUSED" } satisfies FrameMessage).catch(() => {});
}

document.addEventListener(
  "focusin",
  () => {
    if (selectHarness().hasTarget()) reportEditableFocus();
  },
  true
);

// Docs paints to <canvas>; a click into the doc establishes the target without a
// focusin on a normal editable, so report on click too.
document.addEventListener(
  "click",
  () => {
    if (selectHarness().hasTarget()) reportEditableFocus();
  },
  true
);

async function handleMessage(message: TypingMessage): Promise<TypingResponse> {
  switch (message?.type) {
    case "GET_STATUS":
      return { ok: true, status: getStatus() };

    case "STOP_TYPING": {
      // Awaited so the run's unwind (which captures the resumable state after any
      // in-flight insert settles) has finished and the status is final.
      const result = await stopTyping();
      return { ok: result.ok, status: result.status };
    }

    case "RESUME_TYPING": {
      const result = resumeTyping(message.payload);
      return { ok: result.ok, status: result.status, error: result.error };
    }

    case "SET_MODE":
      return { ok: setMode(message.overrideKeys === true), status: getStatus() };

    case "RUN_DIAGNOSTICS": {
      const result = runDiagnostics();
      return { ok: result.ok, status: result.status };
    }

    case "START_TYPING": {
      if (!message.payload || typeof message.payload.text !== "string") {
        return { ok: false, status: getStatus(), error: "Missing settings." };
      }
      const result = startTyping(message.payload, undefined, message.payload.startAt);
      return { ok: result.ok, status: result.status, error: result.error };
    }

    case "RESTART_TYPING": {
      if (!message.payload || typeof message.payload.text !== "string") {
        return { ok: false, status: getStatus(), error: "Missing settings." };
      }
      const result = await restartTyping(message.payload);
      return { ok: result.ok, status: result.status, error: result.error };
    }

    default:
      return { ok: false, status: getStatus(), error: "Unknown message." };
  }
}

function startTyping(
  settings: TypingSettings,
  onSettled?: (result: { ok: boolean; error?: string }) => void,
  startAt = 0,
  erase: ResumeState | null = null
): { ok: boolean; status: TypingStatus; error?: string } {
  if (!settings.text.trim()) {
    setStatus(false, "Add some text first.");
    onSettled?.({ ok: false, error: currentStatus.detail });
    return { ok: false, status: currentStatus, error: currentStatus.detail };
  }

  // A deliberate Start discards any resumable progress from before.
  resumeState = null;
  stopRun("Restarting...", true);

  const { run, resolveHalt } = createRun(onSettled);

  activeRun = run;
  acquireWakeLock();
  setStatus(true, "Starting to type in 3...");

  void runTyping(run, normalizeSettings(settings), null, Number(startAt) || 0, erase)
    .finally(() => resolveHalt())
    .catch(() => {});

  return { ok: true, status: currentStatus };
}

/**
 * Restart: stop the run (its unwind saves how far it got), then a new run deletes
 * that run's text before typing again. With nothing saved, or different text, it is a plain Start.
 */
async function restartTyping(
  payload: TypingSettings & { startAt?: number }
): Promise<{ ok: boolean; status: TypingStatus; error?: string }> {
  await stopTyping();
  const saved = resumeState && isResumeTextCompatible(payload.text, resumeState.settings.text) ? resumeState : null;
  return startTyping(payload, undefined, payload.startAt, saved);
}

/**
 * Continues a stopped run from its saved position. Deliberately popup-only: the
 * console bridge's public contract (start/stop/test/status) is unchanged, and
 * an API consumer that wants the rest typed can simply call start() again.
 */
function resumeTyping(
  payload: ({ text: string } & Partial<TypingSettings>) | undefined
): { ok: boolean; status: TypingStatus; error?: string } {
  if (activeRun) {
    setStatus(true, "Typing Assistant is already typing.");
    return { ok: false, status: currentStatus, error: currentStatus.detail };
  }

  const saved = resumeState;
  if (!saved) {
    const detail = "Nothing to resume. Press Start to begin a new run.";
    setStatus(false, detail);
    return { ok: false, status: currentStatus, error: detail };
  }

  // Only the text identifies the saved cursor. Typing knobs can change after
  // Stop; the resumed run picks up whatever the popup shows now.
  if (payload && !isResumeTextCompatible(payload.text, saved.settings.text)) {
    resumeState = null;
    const detail = "The text changed since the run was stopped. Press Start to retype it.";
    setStatus(false, detail);
    return { ok: false, status: currentStatus, error: detail };
  }

  const liveSettings = normalizeSettings(settingsForResume(saved.settings, payload));

  const { run, resolveHalt } = createRun(() => {});

  activeRun = run;
  acquireWakeLock();
  setStatus(true, "Starting to type in 3...");

  void runTyping(run, liveSettings, saved)
    .finally(() => resolveHalt())
    .catch(() => {});

  return { ok: true, status: currentStatus };
}

/** Bot <-> Override without stopping: the loop reads run.settings each step, so it carries on at the same letter. */
function setMode(override: boolean): boolean {
  const run = activeRun;
  if (!run?.settings || run.settings.overrideKeys === override) return false;
  run.settings.overrideKeys = override;
  run.overrideKeys = override;
  if (override) {
    run.cancelWait?.(); // cut a Bot pause or break short; the next letter waits for your key
    setStatus(true, "Override on. Press any keys to type.");
  } else {
    run.keyQueue = [];
    run.keyWaiter?.("type"); // the step that was waiting for a key goes ahead on its own
    setStatus(true, "Typing...");
  }
  return true;
}

function createRun(
  onSettled: (result: { ok: boolean; error?: string }) => void
): { run: RunState; resolveHalt: () => void } {
  let resolveHalt!: () => void;
  const haltPromise = new Promise<void>((resolve) => {
    resolveHalt = resolve;
  });

  return {
    run: { cancelled: false, activeTypingMs: 0, strayChars: 0, keyQueue: [], haltPromise, onSettled },
    resolveHalt
  };
}

async function stopTyping(): Promise<{ ok: boolean; status: TypingStatus }> {
  const run = activeRun;

  // Nothing to stop: report the live status as-is instead of clobbering a
  // resumable/completed status with a bare "Stopped." (double-Stop race).
  if (!run) {
    return { ok: true, status: currentStatus };
  }

  stopRun("Stopped.");

  // The run may still be finishing a verified insert right now; wait for it to
  // unwind so the reported status (and any saved resume state) is final.
  await run.haltPromise;

  return { ok: true, status: currentStatus };
}

function runDiagnostics(
  onSettled?: (result: { ok: boolean; error?: string }) => void
): { ok: boolean; status: TypingStatus } {
  // Diagnostics move the caret and (on Docs) leave marker text behind, which
  // would corrupt a saved position — so they invalidate it.
  resumeState = null;
  stopRun("Restarting diagnostics...", true);

  const { run, resolveHalt } = createRun(onSettled);

  activeRun = run;
  acquireWakeLock();
  setStatus(true, "Running typing diagnostics in 3...");

  void runTypingDiagnostics(run)
    .finally(() => resolveHalt())
    .catch(() => {});

  return { ok: true, status: currentStatus };
}

function getStatus(): TypingStatus {
  return currentStatus;
}

// `resumable` is intentionally excluded — only finalizeHaltedRun sets it directly.
function setStatus(running: boolean, detail: string, failed = false) {
  currentStatus = { running, detail, failed };
}

function statusForHarness(id: string): string {
  if (id === "docs") return "Checking Google Docs...";
  if (id === "word-online") return "Checking Word Online...";
  return "Checking editor...";
}

function acquireWakeLock() {
  void navigator.locks.request("typing-assistant-active", () =>
    new Promise<void>(resolve => { releaseLock = resolve; })
  );
}

function releaseWakeLock() {
  releaseLock?.();
  releaseLock = null;
}

function stopRun(detail?: string, supersede = false) {
  if (activeRun) {
    activeRun.cancelled = true;
    activeRun.superseded = supersede;
    activeRun.cancelWait?.();
    activeRun = null;
    releaseWakeLock();
  }

  if (detail) {
    setStatus(false, detail);
  }
}

async function runTyping(
  run: RunState,
  settings: TypingSettings,
  resume: ResumeState | null = null,
  startAt = 0,
  erase: ResumeState | null = null
) {
  // Where this run's text begins; a resume keeps its original run's start.
  let startIndex = resume ? resume.startIndex : Math.max(0, Math.floor(startAt));
  // First position NOT yet provably committed. Everything the loop verifies
  // moves it forward, so every exit path — including a failure thrown out of an
  // in-flight mutation — can snapshot a consistent resume point.
  let haltPoint = resume ? resume.nextIndex : startIndex;
  let harnessId = resume ? resume.harnessId : "default";
  run.settings = settings;
  const halt = (at: number) => finalizeHaltedRun(run, settings, resume, harnessId, at, startIndex);

  // A resumed run inherits the saved run's un-corrected strays: they are still
  // sitting in the editor until prepareResume deletes them, so a Stop that
  // lands before or during cleanup must carry them into the new saved state.
  // A restart inherits them the same way, before erasing the old run's text.
  const previous = resume ?? erase;
  if (previous) {
    run.strayChars = previous.strayChars;
  }

  try {
    // No countdown in override mode: nothing types until you press a key anyway.
    if (!settings.overrideKeys) await runCountdown(run);

    if (run.cancelled || activeRun !== run) {
      // Routed through finalize so a resumed run stopped during the countdown
      // keeps its saved point (and strays) alive instead of losing them.
      await halt(haltPoint);
      return;
    }

    const harness = selectHarness({
      onFirstWrite: () => {
        run.wrote = true;
        setStatus(true, "Typing...");
      },
      isCancelled: () => run.cancelled || activeRun !== run,
      betweenDeletes: () => wait(run, randomBetween(35, 85), true)
    });
    harnessId = harness.id;

    // Stays "Checking..." until a character is PROVEN to have landed, so a
    // document that rejects our input never shows a fake progress percentage.
    setStatus(true, statusForHarness(harness.id));

    // Markers like **bold** are pressed as shortcuts, not typed. Resume indexes count the typed text.
    const { plain: text, toggles, blocks, colors } = parseFormatting(normalizeResumeText(settings.text));

    if (!resume) {
      startIndex = Math.min(startIndex, text.length);
      haltPoint = startIndex;
    }

    if (resume) {
      await prepareResume(run, harness, text, resume);
      if (run.cancelled || activeRun !== run) {
        await halt(haltPoint);
        return;
      }
    }

    if (erase) {
      // Same checks as Resume (strays deleted, editor still ends with our text), then remove that text.
      await prepareResume(run, harness, text, erase);
      setStatus(true, "Erasing the last run...");
      const toErase = erase.nextIndex - erase.startIndex;
      const erased = await harness.delete(toErase);
      if (erased < toErase || run.cancelled || activeRun !== run) {
        // Part of the old text is gone, so no saved point matches the editor any more.
        await finalizeHaltedRun(run, settings, null, harnessId, startIndex, startIndex);
        return;
      }
    }

    let stopIndex: number | null = null;

    if (settings.overrideKeys) {
      run.overrideKeys = true;
      setStatus(true, "Override on. Click into the page and press any keys to type.");
    }

    const firstIndex = resume ? resume.nextIndex : startIndex;

    // Starting mid-text: switch on any formatting that is open at that point (assumes the caret starts plain).
    if (!resume && firstIndex > 0) {
      const open = new Map<string, number>();
      for (const [i, kinds] of toggles) if (i < firstIndex) for (const k of kinds) open.set(k, (open.get(k) ?? 0) + 1);
      for (const [kind, n] of open) if (n % 2 === 1) await harness.format?.(kind as FormatKind);
      // And the alignment of the paragraph it starts in (page breaks before it are already in the document).
      const align = [...blocks].filter(([i]) => i < firstIndex).flatMap(([, k]) => k).filter((k) => k !== "pagebreak").at(-1);
      if (align && align !== "left") await harness.block?.(align);
    }
    // Colors are set, not toggled: apply the latest change per kind, and only when it differs from what the caret has.
    // Like the B/I/U toggles, this assumes the caret starts in default black with no highlight.
    const caretColor: Record<ColorKind, string | null> = { color: null, highlight: null };
    const applyColors = async (from: number, to: number) => {
      const want = { ...caretColor };
      for (let k = from; k <= to; k += 1) for (const c of colors.get(k) ?? []) want[c.kind] = c.value;
      for (const kind of ["color", "highlight"] as const) {
        if (want[kind] === caretColor[kind]) continue;
        await harness.color?.(kind, want[kind]);
        caretColor[kind] = want[kind];
      }
    };
    if (resume) {
      // Resume continues at the caret, which still has the colors of where the run stopped.
      for (let k = 0; k < firstIndex; k += 1) for (const c of colors.get(k) ?? []) caretColor[c.kind] = c.value;
    } else if (firstIndex > 0) await applyColors(0, firstIndex - 1);
    // Formatting toggles fire once per index, so retyping after Backspace doesn't flip them back.
    // shortcut: backspacing across a bold/italic boundary can leave the wrong style; track it per index if that matters.
    let formattedThrough = firstIndex - 1;

    for (let index = firstIndex; index < text.length; index += 1) {
      if (run.cancelled || activeRun !== run) {
        stopIndex = index;
        break;
      }

      const char = text[index];

      // Override keystrokes: no breaks; typos and false starts still happen, paced by your key presses.
      if (!settings.overrideKeys && shouldTakeLongBreak(run, settings, text, index)) {
        await takeLongBreak(run, settings);
      } else if (!settings.overrideKeys && shouldTakeBreak(run, settings, text, index)) {
        await takeBreak(run, settings);
      }

      if (isWordStart(text, index) && Math.random() < settings.detourRate / 100) {
        const detourWord = pickDetourWord(text, index);

        if (detourWord) {
          setStatus(true, `Typing... then deleting "${detourWord}"`);
          // typeLiteral accounts for every temporary char it inserts.
          await typeLiteral(run, harness, detourWord, settings, false);
          if (settings.overrideKeys) {
            // One key press per deleted letter, like holding Backspace yourself.
            for (let i = 0; i < detourWord.length && (await nextKeyPress(run)); i += 1) {
              run.strayChars = Math.max(0, run.strayChars - (await harness.delete(1)));
            }
          } else {
            await wait(run, randomBetween(180, 320), true);
            const deleted = await harness.delete(detourWord.length);
            run.strayChars = Math.max(0, run.strayChars - deleted);
            await wait(run, randomBetween(80, 160), true);
          }
          setStatus(true, "Typing...");
        }
      }

      if (run.cancelled || activeRun !== run) {
        stopIndex = index;
        break;
      }

      if (settings.overrideKeys) {
        const key = await nextKeyPress(run);
        if (!key || run.cancelled || activeRun !== run) {
          stopIndex = index;
          break;
        }
        if (key === "back") {
          // Backspace removes the last character typed; the next key press types it again.
          if (index > 0) {
            index -= await harness.delete(1);
            haltPoint = index;
          }
          index -= 1; // the loop's += 1 lands back on the same position
          continue;
        }
      }

      if (index > formattedThrough) {
        // Paragraph actions for every index since the last check: a pasted run of characters can skip some.
        for (let k = formattedThrough + 1; k <= index; k += 1) for (const kind of blocks.get(k) ?? []) await harness.block?.(kind);
        for (const kind of toggles.get(index) ?? []) await harness.format?.(kind);
        await applyColors(formattedThrough + 1, index);
        formattedThrough = index;
      }

      if (shouldMistype(char, settings) && !run.cancelled) {
        const typo = getNearbyTypo(char);

        if (typo) {
          // Override mode: the wrong letter, its deletion and the right letter each take a key press.
          await harness.insert(typo);
          run.strayChars += 1;
          if (!(await pace(run, settings, charDelay(typo, settings) * 0.8))) {
            stopIndex = index;
            break;
          }
          const deleted = await harness.delete(1);
          run.strayChars = Math.max(0, run.strayChars - deleted);
          if (!(await pace(run, settings, charDelay(char, settings) * 0.45))) {
            stopIndex = index;
            break;
          }
        }
      }

      if (run.cancelled || activeRun !== run) {
        stopIndex = index;
        break;
      }

      const consumed = await harness.insert(char, text.slice(index + 1));
      if (!settings.overrideKeys) await wait(run, charDelay(char, settings, text[index + 1]), true);

      // On builds that reject lone whitespace it was pasted together with the
      // following character(s), which already landed — skip them.
      index += consumed;

      // The insert (plus any paired followers) is verified, so everything
      // through `index` is committed and the resume point moves past it.
      haltPoint = index + 1;

      if (index > 0 && index % 5 === 0) {
        const progress = Math.round((index / text.length) * 100);
        setStatus(true, `Typing... ${progress}%`);
      }
    }

    if (stopIndex !== null) {
      await halt(stopIndex);
      return;
    }

    if (!run.cancelled && activeRun === run) {
      for (const kind of toggles.get(text.length) ?? []) await harness.format?.(kind);
      await applyColors(formattedThrough + 1, text.length);
      activeRun = null;
      releaseWakeLock();
      // Completion means nothing is left to continue — drop any stale point.
      resumeState = null;
      if (run.overrideKeys) {
        // You are still mashing keys when the text runs out: swallow them for a moment so they don't land in the page.
        keyLockUntil = Date.now() + OVERRIDE_END_LOCK_MS;
        setStatus(false, "Finished typing. Keys are paused for 3 seconds.");
      } else {
        setStatus(false, "Finished typing.");
      }
      run.onSettled?.({ ok: true });
    }
  } catch (error) {
    const cancelled = run.cancelled || activeRun !== run;

    if (cancelled) {
      // Stop or supersession raced a failing mutation; the loop index above is
      // still authoritative for what had verified before it.
      await halt(haltPoint);
      return;
    }

    if (activeRun === run) {
      activeRun = null;
      releaseWakeLock();
    }

    // A failed run leaves the editor in an unverified state relative to any
    // saved point, so that point can no longer be trusted.
    resumeState = null;

    const detail = error instanceof Error ? error.message : "Typing failed.";
    setStatus(false, detail, true);
    run.onSettled?.({ ok: false, error: detail });
  }
}

/**
 * Finalizes a run that ended early: Stop, supersession, or a stop observed
 * while a correction was mid-flight.
 *
 * The snapshot is taken HERE — after the loop's in-flight verified insert has
 * resolved — never synchronously inside stopRun. An insertion that was already
 * running when Stop was pressed lands before its await returns, and the loop
 * index advances past it, so the saved position can never assume a write that
 * had not happened yet (and never misses one that did).
 */
async function finalizeHaltedRun(
  run: RunState,
  settings: TypingSettings,
  resume: ResumeState | null,
  harnessId: string,
  nextIndex: number,
  startIndex: number
): Promise<void> {
  // A superseded run (a newer Start/Resume/diagnostics took over) owns nothing:
  // its successor is live and already set the status it wants.
  if (run.superseded || (activeRun !== null && activeRun !== run)) {
    run.onSettled?.({ ok: false, error: "cancelled" });
    return;
  }

  activeRun = null;
  releaseWakeLock();

  if (nextIndex > startIndex) {
    resumeState = {
      settings: { ...settings, text: normalizeResumeText(settings.text) },
      nextIndex,
      strayChars: run.strayChars,
      harnessId,
      startIndex
    };
    currentStatus = {
      running: false,
      detail: joinResumeDetail(nextIndex - startIndex, run.strayChars),
      resumable: true
    };
  } else if (resume) {
    // A resumed run that gained nothing keeps the original stop point alive.
    currentStatus = { running: false, detail: "Stopped.", resumable: true };
  } else {
    setStatus(false, "Stopped.");
  }

  run.onSettled?.({ ok: false, error: "cancelled" });
}

function joinResumeDetail(nextIndex: number, strayChars: number): string {
  const typed =
    nextIndex === 1
      ? "1 character was typed"
      : `${nextIndex} characters were typed`;

  return strayChars > 0
    ? `Stopped. ${typed} — press Resume to continue (pending corrections will be cleaned up first).`
    : `Stopped. ${typed} — press Resume to continue.`;
}

/**
 * Re-establishes the world a stopped run left behind: deletes stray characters
 * a cancelled correction left behind, refuses when the text changed under us,
 * and verifies the saved position still matches the document before typing on.
 */
async function prepareResume(
  run: RunState,
  harness: Harness,
  text: string,
  resume: ResumeState
): Promise<void> {
  if (resume.harnessId !== harness.id) {
    throw new Error("The editor changed since the run was stopped. Press Start to retype it.");
  }

  if (resume.strayChars > 0) {
    setStatus(true, "Cleaning up after the stopped run...");
    const deleted = await harness.delete(resume.strayChars);
    // run.strayChars was seeded from the saved state, so after cleanup it holds
    // exactly the strays still present — finalize saves it if this cleanup
    // itself gets interrupted.
    run.strayChars = Math.max(0, run.strayChars - deleted);
  }

  if (resume.nextIndex > resume.startIndex && (harness.id === "default" || harness.id === "word-online")) {
    const target = harness.ensureTarget();
    const current =
      harness.id === "word-online"
        ? readWordContent(target.element)
        : readEditableContent(target.element);
    const expected = text.slice(resume.startIndex, resume.nextIndex);

    if (!endsWithTypedText(current, expected)) {
      throw new Error("The text changed since the run was stopped. Press Start to retype it.");
    }
  }

  // Resume verifies its first insert before counting any progress, so a stale
  // point against a modified editor fails here instead of corrupting the text.
  setStatus(true, `Resuming from character ${resume.nextIndex}...`);
}

async function runTypingDiagnostics(run: RunState) {
  const harness = selectHarness({ isCancelled: () => run.cancelled || activeRun !== run });

  // Off Google Docs there is no editor-build matrix to probe — a standard
  // editable either accepts our verified insert or it doesn't. Test it once.
  if (harness.id !== "docs") {
    await runGenericDiagnostics(run, harness);
    return;
  }

  try {
    await runCountdownWithPrefix(run, "Running typing diagnostics");

    for (const method of DIAGNOSTIC_METHODS) {
      if (run.cancelled || activeRun !== run) {
        run.onSettled?.({ ok: false, error: "cancelled" });
        return;
      }

      setStatus(true, `Testing ${method.label}: ${method.description}`);

      try {
        method.run();
      } catch {
        // Ignore per-method failures so the rest of the matrix still runs.
      }

      await wait(run, 900, false);
    }

    if (!run.cancelled && activeRun === run) {
      activeRun = null;
      releaseWakeLock();
      setStatus(false, "Diagnostics finished. Check which markers appeared in the doc.");
      run.onSettled?.({ ok: true });
    }
  } catch (error) {
    if (activeRun === run) {
      activeRun = null;
      releaseWakeLock();
    }

    const detail = error instanceof Error ? error.message : "Diagnostics failed.";
    setStatus(false, detail);
    run.onSettled?.({ ok: false, error: detail });
  }
}

async function runGenericDiagnostics(run: RunState, harness: Harness) {
  try {
    await runCountdownWithPrefix(run, "Testing this text box");

    if (run.cancelled || activeRun !== run) {
      run.onSettled?.({ ok: false, error: "cancelled" });
      return;
    }

    const marker = "Typing Assistant test";

    for (const char of marker) {
      if (run.cancelled || activeRun !== run) {
        run.onSettled?.({ ok: false, error: "cancelled" });
        return;
      }
      await harness.insert(char);
      await wait(run, 55, false);
    }

    // Clean up the marker so the probe leaves the field as it found it.
    await harness.delete(marker.length);

    if (!run.cancelled && activeRun === run) {
      activeRun = null;
      releaseWakeLock();
      setStatus(false, "Test passed — this text box accepts Typing Assistant input.");
      run.onSettled?.({ ok: true });
    }
  } catch (error) {
    if (activeRun === run) {
      activeRun = null;
      releaseWakeLock();
    }

    const detail = error instanceof Error ? error.message : "Test failed.";
    setStatus(false, detail, true);
    run.onSettled?.({ ok: false, error: detail });
  }
}

async function runCountdown(run: RunState) {
  await runCountdownWithPrefix(run, "Starting to type");
}

async function runCountdownWithPrefix(run: RunState, prefix: string) {
  for (const step of [3, 2, 1]) {
    if (run.cancelled || activeRun !== run) {
      return;
    }

    setStatus(true, `${prefix} in ${step}...`);
    await wait(run, 1000, false);
  }
}

function normalizeSettings(settings: TypingSettings): TypingSettings {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  const breakMinSeconds = clamp(Math.round(merged.breakMinSeconds), 3, 60);
  const breakMaxSeconds = clamp(Math.round(merged.breakMaxSeconds), breakMinSeconds, 90);

  return {
    text: merged.text,
    wpm: clamp(Math.round(merged.wpm), 20, 150),
    speedVariance: clamp(Math.round(merged.speedVariance), 0, 80),
    typoRate: clamp(Math.round(merged.typoRate), 0, 30),
    detourRate: clamp(Math.round(merged.detourRate), 0, 25),
    breakFrequencySeconds: clamp(Math.round(merged.breakFrequencySeconds), 10, 600),
    breakFrequencyVariance: clamp(Math.round(merged.breakFrequencyVariance), 0, 100),
    breakMinSeconds,
    breakMaxSeconds,
    longBreakEveryMinutes: clamp(Math.round(Number(merged.longBreakEveryMinutes) || 0), 0, 60),
    longBreakMinutes: clamp(Number(merged.longBreakMinutes) || 1, 0.5, 15),
    overrideKeys: merged.overrideKeys === true
  };
}

function shouldMistype(char: string, settings: TypingSettings) {
  return /[a-zA-Z,./]/.test(char) && Math.random() < settings.typoRate / 100;
}

function shouldTakeBreak(
  run: RunState,
  settings: TypingSettings,
  text: string,
  index: number
) {
  if (run.nextBreakThresholdMs === undefined) {
    run.nextBreakThresholdMs = computeBreakThreshold(settings);
  }

  if (run.activeTypingMs < run.nextBreakThresholdMs) {
    return false;
  }

  const previousChar = text[index - 1] ?? "";
  return /\s|[.,!?;:]/.test(previousChar);
}

function computeBreakThreshold(settings: TypingSettings) {
  const variance = settings.breakFrequencyVariance / 100;
  const multiplier = 1 + (Math.random() * 2 - 1) * variance;
  return Math.max(1000, settings.breakFrequencySeconds * 1000 * multiplier);
}

async function takeBreak(run: RunState, settings: TypingSettings) {
  const durationSeconds = randomBetween(settings.breakMinSeconds, settings.breakMaxSeconds);
  run.activeTypingMs = 0;
  run.nextBreakThresholdMs = computeBreakThreshold(settings);
  setStatus(true, `Taking a ${durationSeconds.toFixed(1)}s break...`);
  await wait(run, durationSeconds * 1000, false);
  setStatus(true, run.overrideKeys ? "Override on. Press any keys to type." : "Typing...");
}

/** A long break is due once enough typing time passed (that time varies 20% too), at a word boundary. */
function shouldTakeLongBreak(run: RunState, settings: TypingSettings, text: string, index: number) {
  if (!settings.longBreakEveryMinutes) return false;
  run.nextLongBreakMs ??= settings.longBreakEveryMinutes * 60000 * randomBetween(0.8, 1.2);
  return (run.longTypingMs ?? 0) >= run.nextLongBreakMs && /\s|[.,!?;:]/.test(text[index - 1] ?? "");
}

async function takeLongBreak(run: RunState, settings: TypingSettings) {
  // Random within 15% of the set length: 2 min can be 1:58 or 2:13.
  const ms = settings.longBreakMinutes * 60000 * randomBetween(0.85, 1.15);
  run.longTypingMs = 0;
  run.nextLongBreakMs = undefined;
  run.activeTypingMs = 0; // no short break right after a long one
  const s = Math.round(ms / 1000);
  setStatus(true, `Taking a ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} break...`);
  await wait(run, ms, false);
  setStatus(true, run.overrideKeys ? "Override on. Press any keys to type." : "Typing...");
}

function isWordStart(text: string, index: number) {
  const current = text[index];
  const previous = text[index - 1] ?? " ";
  return /[A-Za-z]/.test(current) && !/[A-Za-z]/.test(previous);
}

function pickDetourWord(text: string, index: number) {
  const future = Array.from(text.slice(index).matchAll(/\b[A-Za-z][A-Za-z'-]{2,10}\b/g))
    .map((match) => match[0])
    .slice(1, 8)
    .filter((word) => word.length >= 3 && word.length <= 10);

  if (!future.length) {
    return null;
  }

  return future[Math.floor(Math.random() * future.length)];
}

async function typeLiteral(
  run: RunState,
  harness: Harness,
  text: string,
  settings: TypingSettings,
  allowMistakes: boolean
) {
  for (const char of text) {
    // In override mode each character of a false start also waits for a key press (Backspace included).
    if (settings.overrideKeys && !(await nextKeyPress(run))) {
      return;
    }

    if (run.cancelled || activeRun !== run) {
      return;
    }

    if (allowMistakes && shouldMistype(char, settings)) {
      const typo = getNearbyTypo(char);

      if (typo) {
        await harness.insert(typo);
        run.strayChars += 1;
        await wait(run, charDelay(typo, settings) * 0.8, true);
        const deleted = await harness.delete(1);
        run.strayChars = Math.max(0, run.strayChars - deleted);
      }
    }

    await harness.insert(char);
    run.strayChars += 1;
    if (!settings.overrideKeys) await wait(run, charDelay(char, settings), true);
  }
}

function charDelay(char: string, settings: TypingSettings, next?: string) {
  // After Enter, a moment to think before the next paragraph (a blank line gets one pause, not two).
  if (char === "\n" && next !== undefined && next !== "\n") return randomBetween(1500, 4000);
  const baseDelay = 60000 / (settings.wpm * 5);
  const variance = settings.speedVariance / 100;
  const minMultiplier = Math.max(0.12, 1 - variance);
  const maxMultiplier = 1 + variance;
  let delay = baseDelay * randomBetween(minMultiplier, maxMultiplier);

  // People type a word in one quick burst, then pause before the next one; same average speed overall.
  if (char === " ") {
    delay *= 1.8;
  } else if (/[A-Za-z']/.test(char)) {
    delay *= 0.78;
  } else if (char === "\n") {
    delay *= 3.8;
  } else if (/[.,!?;:]/.test(char)) {
    delay *= 2.7;
  }

  return delay;
}

async function wait(run: RunState, ms: number, countsTowardTyping: boolean) {
  if (countsTowardTyping) {
    run.activeTypingMs += ms;
    run.longTypingMs = (run.longTypingMs ?? 0) + ms;
  }

  if (run.cancelled || activeRun !== run) {
    return;
  }

  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      run.cancelWait = undefined;
      resolve();
    }, ms);
    run.cancelWait = () => {
      window.clearTimeout(timer);
      run.cancelWait = undefined;
      resolve();
    };
  });
}

type OverrideKey = "type" | "back";

/** Waits for the next key press in override mode, otherwise for `ms`. False once the run was stopped. */
async function pace(run: RunState, settings: TypingSettings, ms: number): Promise<boolean> {
  if (settings.overrideKeys) return (await nextKeyPress(run)) !== null;
  await wait(run, ms, true);
  return !run.cancelled && activeRun === run;
}

/** Resolves with the next real key press (or one already queued), or null right away on Stop. */
function nextKeyPress(run: RunState): Promise<OverrideKey | null> {
  if (run.cancelled || activeRun !== run) return Promise.resolve(null);
  const queued = run.keyQueue.shift();
  if (queued) return Promise.resolve(queued);

  return new Promise((resolve) => {
    const done = (key: OverrideKey | null) => {
      run.keyWaiter = undefined;
      run.cancelWait = undefined;
      resolve(key);
    };
    run.keyWaiter = done;
    run.cancelWait = () => done(null);
  });
}

function randomBetween(min: number, max: number) {
  return min + Math.random() * (max - min);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

// ---- Keybinds: start/stop typing, and override keystrokes on/off, without opening the popup ----

let hotkey = DEFAULT_HOTKEY;
let overrideHotkey = DEFAULT_OVERRIDE_HOTKEY;
void chrome.storage.local
  .get([HOTKEY_STORAGE_KEY, OVERRIDE_HOTKEY_STORAGE_KEY])
  .then((r) => {
    if (isHotkey(r[HOTKEY_STORAGE_KEY])) hotkey = r[HOTKEY_STORAGE_KEY];
    if (isHotkey(r[OVERRIDE_HOTKEY_STORAGE_KEY])) overrideHotkey = r[OVERRIDE_HOTKEY_STORAGE_KEY];
  })
  .catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const next = changes[HOTKEY_STORAGE_KEY]?.newValue;
  if (isHotkey(next)) hotkey = next;
  const nextOverride = changes[OVERRIDE_HOTKEY_STORAGE_KEY]?.newValue;
  if (isHotkey(nextOverride)) overrideHotkey = nextOverride;
});

// Lone modifiers can't change the page, so they pass even mid-run (they're half of every keybind).
const LONE_MODIFIER = /^(Shift|Control|Alt|Meta|CapsLock|Fn)$/;
// In override mode these are swallowed but type nothing: they would move the caret or select.
const OVERRIDE_NO_OP = /^(Escape|Arrow\w+|Home|End|PageUp|PageDown|F\d+|Insert|ContextMenu|Unidentified|Dead)$/;

// After an Override run finishes, keys are swallowed until this time.
const OVERRIDE_END_LOCK_MS = 3000;
let keyLockUntil = 0;
const keysLocked = () => Date.now() < keyLockUntil;

function onHotkey(e: KeyboardEvent) {
  // isTrusted skips the keys this extension types itself.
  if (!e.isTrusted) return;

  const override = matchesHotkey(e, overrideHotkey);
  if (override || matchesHotkey(e, hotkey)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) {
      void chrome.runtime.sendMessage({ type: "HOTKEY", override } satisfies FrameMessage).catch(() => {});
    }
    return;
  }

  // While typing, no real key reaches the page: a stray key, shortcut, paste or selection would corrupt the text.
  const run = activeRun;
  if (!(run || keysLocked()) || LONE_MODIFIER.test(e.key)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!run) return;

  // Override keystrokes: each plain key types the next character; Backspace deletes the last one.
  if (!run.overrideKeys || e.metaKey || e.ctrlKey || e.altKey || OVERRIDE_NO_OP.test(e.key)) return;
  const key: OverrideKey = e.key === "Backspace" ? "back" : "type";
  if (run.keyWaiter) run.keyWaiter(key);
  else run.keyQueue.push(key);
}

// Also swallow the matching keypress/keyup, which some editors type from instead of keydown.
function onKeyFollowUp(e: KeyboardEvent) {
  if (!e.isTrusted || !(activeRun || keysLocked()) || LONE_MODIFIER.test(e.key)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

// Once text is landing, clicks, selection, drag, paste and cut would move the caret or replace text.
// Before the first character they still work, so you can click where the text should go.
const BLOCKED_MOUSE_EVENTS = [
  "pointerdown", "mousedown", "mouseup", "click", "dblclick", "auxclick",
  "contextmenu", "selectstart", "dragstart", "drop", "paste", "cut"
];
function onInterference(e: Event) {
  if (!e.isTrusted || !activeRun?.wrote) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

function guard(target: Window | Document) {
  target.addEventListener("keydown", onHotkey as EventListener, true);
  target.addEventListener("keypress", onKeyFollowUp as EventListener, true);
  target.addEventListener("keyup", onKeyFollowUp as EventListener, true);
  for (const type of BLOCKED_MOUSE_EVENTS) target.addEventListener(type, onInterference, true);
}

guard(window);

// Google Docs takes keys in a same-origin inner frame that content scripts don't run in,
// so hook same-origin frames from here. The service worker drops a second press within
// 400 ms in case a frame is also hooked by its own content script.
const hookedDocs = new WeakSet<Document>();
function hookFrames() {
  for (const frame of document.querySelectorAll("iframe")) {
    try {
      const doc = frame.contentDocument;
      if (doc && !hookedDocs.has(doc)) {
        hookedDocs.add(doc);
        guard(doc);
      }
    } catch {
      // Cross-origin frame: its own content script handles it.
    }
  }
}
setInterval(hookFrames, 1000);
hookFrames();
