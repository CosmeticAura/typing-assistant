import { useCallback, useEffect, useRef, useState } from "react";

import {
  DEFAULT_SETTINGS,
  type TypingMessage,
  type TypingResponse,
  type TypingSettings,
  type TargetFrameResponse,
  type TypingStatus
} from "~/types";
import "./popup.css";
import { VERSION_TAG } from "~/lib/version";
import { DOCS_PALETTE, editorToMarked, htmlToMarked, markedToHtml, parseFormatting, type ColorKind, type FormatKind } from "~/lib/formatting";
import {
  DEFAULT_HOTKEY,
  DEFAULT_OVERRIDE_HOTKEY,
  HOTKEY_STORAGE_KEY,
  OVERRIDE_HOTKEY_STORAGE_KEY,
  hasModifier,
  hotkeyFromEvent,
  hotkeyLabel,
  isHotkey,
  type Hotkey
} from "~/lib/hotkey";

// Light mode only. Set before the first render so the popup never flashes dark.
document.body.dataset.theme = "light";

const FORMAT_KEYS: Record<string, FormatKind> = { b: "bold", i: "italic", u: "underline" };
const FORMATS = ["bold", "italic", "underline"] as const;
// Docs' names for its palette, so screen readers and tooltips say "light red 2", not a hex code.
const HUES = ["red berry", "red", "orange", "yellow", "green", "cyan", "cornflower blue", "blue", "purple", "magenta"];
const GRAYS = ["black", "dark gray 4", "dark gray 3", "dark gray 2", "dark gray 1", "gray", "light gray 1", "light gray 2", "light gray 3", "white"];
const SHADES = ["", "", "light 3", "light 2", "light 1", "dark 1", "dark 2", "dark 3"];
const colorName = (row: number, col: number) => (row === 0 ? GRAYS[col] : row === 1 ? HUES[col] : `${SHADES[row].replace(/ \d/, "")} ${HUES[col]} ${SHADES[row].slice(-1)}`);
const MOD = /Mac/i.test(navigator.platform) ? "Cmd" : "Ctrl";

type StatusState = "idle" | "running" | "error" | "done";

function stateForStatus(status: TypingStatus, settled: StatusState): StatusState {
  if (status.failed) return "error";
  return status.running ? "running" : settled;
}

const TITLE = "Typing Assistant";
const TITLE_SPLIT = 6;

const AUTO_KEYS = ["breakFrequencySeconds", "breakMaxSeconds"] as const;
type AutoKey = (typeof AUTO_KEYS)[number];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Long text gets more frequent, longer breaks. A short reply barely pauses.
function autoFor(text: string): Pick<TypingSettings, AutoKey> {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return {
    breakFrequencySeconds: clamp(Math.round((180 - words / 5) / 5) * 5, 45, 180),
    breakMaxSeconds: clamp(Math.round(8 + words / 50), 4, 25)
  };
}

// Eases the shown value toward `value` when a paste moved it. Typing and drags snap.
function useGlide(value: number, glide: boolean, ms = 220) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const userSet = useRef<number | null>(null);

  useEffect(() => {
    const from = shownRef.current;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!glide || userSet.current === value || from === value || reduce) {
      shownRef.current = value;
      setShown(value);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      shownRef.current = from + (value - from) * (1 - (1 - p) ** 3);
      setShown(shownRef.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, glide, ms]);

  // During a drag, render the dragged value directly so React never pulls the thumb back.
  const current = userSet.current === value ? value : shown;
  return { current, gliding: current !== value, markUser: (v: number) => { userSet.current = v; } };
}

function MixRow({ id, label, unit, min, max, step = 1, value, onChange, autoConfig, glide = false }: {
  id: string; label: string; unit: string;
  min: number; max: number; step?: number;
  value: number; onChange: (v: number) => void;
  autoConfig?: boolean;
  glide?: boolean;
}) {
  const { current, gliding, markUser } = useGlide(value, glide);
  const pct = (current - min) / (max - min) * 100;

  return (
    <div className="mix-row">
      <label className="mr-label" htmlFor={id}>
        {label}
        {autoConfig && <span key={value} className="auto-badge" role="img" aria-label="auto, follows text length">●</span>}
      </label>
      <div className="mr-track-wrap">
        <input
          id={id}
          type="range" min={min} max={max}
          step={gliding ? "any" : step}
          value={current}
          style={{ "--pct": `${pct}%` } as React.CSSProperties}
          onChange={e => {
            const v = Number(e.target.value);
            markUser(v);
            onChange(v);
          }}
        />
      </div>
      <span className="mr-val"><span>{value}</span><em>{unit}</em></span>
    </div>
  );
}

const IS_MAC = /Mac/i.test(navigator.platform);

/** Shows a keybind. Change records the next combo pressed, and Esc (or Save) keeps it. */
function KeybindRow({
  storageKey,
  fallback,
  label,
  idleHint
}: {
  storageKey: string;
  fallback: Hotkey;
  label: string;
  idleHint: string;
}) {
  const [saved, setSaved] = useState<Hotkey>(fallback);
  const [recording, setRecording] = useState(false);
  const [draft, setDraft] = useState<Hotkey | null>(null);
  const [hint, setHint] = useState("");

  useEffect(() => {
    chrome.storage.local
      .get(storageKey)
      .then((r) => {
        if (isHotkey(r[storageKey])) setSaved(r[storageKey]);
      })
      .catch(() => {});
  }, [storageKey]);

  const finish = useCallback(() => {
    if (draft) {
      void chrome.storage.local.set({ [storageKey]: draft }).catch(() => {});
      setSaved(draft);
    }
    setDraft(null);
    setHint("");
    setRecording(false);
  }, [draft, storageKey]);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      // Capture phase, so the editor's own shortcuts (Cmd+B and friends) never see these keys.
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return finish();
      const next = hotkeyFromEvent(e);
      if (["Shift", "Alt", "Control", "Meta"].includes(e.key)) {
        return setHint(hotkeyLabel({ ...next, code: "" }, IS_MAC) || "Press keys…");
      }
      if (!hasModifier(next)) return setHint(`Add Ctrl, Option or Cmd to ${hotkeyLabel(next, IS_MAC)}`);
      setDraft(next);
      setHint("");
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [recording, finish]);

  const shown = recording ? (draft ? hotkeyLabel(draft, IS_MAC) : "Press keys…") : hotkeyLabel(saved, IS_MAC);
  const help = recording
    ? hint || (draft ? "Press Esc to save" : "Press your new shortcut, then Esc")
    : idleHint;

  return (
    <section className={recording ? "keybind is-rec" : "keybind"} aria-label={label}>
      <span className="keybind__label">{label}</span>
      <kbd>{shown}</kbd>
      <span className="keybind__hint" aria-live="polite">{help}</span>
      <button
        type="button"
        className="keybind__btn"
        onClick={() => (recording ? finish() : (setDraft(null), setHint(""), setRecording(true)))}
      >
        {recording ? "Save" : "Change"}
      </button>
    </section>
  );
}

const STORAGE_KEY = "typingAssistantSettings";

/** Where each word starts in the page editor, in the same order as the words of the typed text. */
function domWordStarts(root: HTMLElement): [Text, number][] {
  const starts: [Text, number][] = [];
  let afterSpace = true;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      const text = node.data;
      for (let i = 0; i < text.length; i += 1) {
        const space = /\s/.test(text[i]);
        if (!space && afterSpace) starts.push([node, i]);
        afterSpace = space;
      }
    } else if (/^(BR|DIV|P|LI)$/.test((node as Element).tagName)) {
      afterSpace = true; // a new line, even with no space character
    }
  }
  return starts;
}

export default function Popup() {
  const [settings, setSettings] = useState<TypingSettings>(DEFAULT_SETTINGS);
  const [statusDetail, setStatusDetail] = useState<string>(
    "Idle. Click into any text box, then press Start."
  );
  const [statusState, setStatusState] = useState<StatusState>("idle");
  const [resumable, setResumable] = useState(false);
  const [titleLen, setTitleLen] = useState(TITLE.length);
  const loaded = useRef(false);
  // Sliders the user dragged this session. Those stop following the text.
  const [manual, setManual] = useState<Set<AutoKey>>(new Set());
  // Set by a paste that replaces all the text. New text starts over, so the pins go.
  const freshPaste = useRef(false);
  const editor = useRef<HTMLDivElement>(null);
  // The marked text the page editor last produced, so its own edits never re-render it (that would move the caret).
  const lastEmitted = useRef<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(() => localStorage.getItem("optionsOpen") !== "0");
  useEffect(() => localStorage.setItem("optionsOpen", optionsOpen ? "1" : "0"), [optionsOpen]);
  const [active, setActive] = useState<Record<FormatKind, boolean>>({ bold: false, italic: false, underline: false });
  // Which color menu is open, and the last color picked in each (the bar under the button, like Docs).
  const [palette, setPalette] = useState<ColorKind | null>(null);
  const [lastColor, setLastColor] = useState<Record<ColorKind, string>>({ color: "#000000", highlight: "#ffff00" });
  // Pasted text arrives all at once, so the sliders glide to it. Typed text snaps.
  const pasted = useRef(false);
  const [glide, setGlide] = useState(false);
  // Start at: which word of the text the next Start or Restart begins from (1 = the beginning).
  const [startWord, setStartWord] = useState(1);
  const plain = parseFormatting(settings.text).plain;
  const wordStarts = [...plain.matchAll(/\S+/g)].map((m) => m.index ?? 0);
  const startWordShown = Math.min(startWord, Math.max(1, wordStarts.length));
  const startAt = wordStarts[startWordShown - 1] ?? 0;
  const scrollToStart = useRef(false);
  const firstLine = plain.slice(startAt).split("\n")[0];
  const preview = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine;

  // Rough finish time: characters at the set speed, plus the average break.
  const typingSec = ((plain.length - startAt) * 60) / (settings.wpm * 5);
  const breakSec = Math.floor(typingSec / settings.breakFrequencySeconds) * ((settings.breakMinSeconds + settings.breakMaxSeconds) / 2);
  const longSec = settings.longBreakEveryMinutes ? Math.floor(typingSec / 60 / settings.longBreakEveryMinutes) * settings.longBreakMinutes * 60 : 0;
  const minutes = Math.round((typingSec + breakSec + longSec) / 60);
  const words = wordStarts.length - (startWordShown - 1);
  const estimate = `${words} words, about ${minutes < 1 ? "1 min" : `${minutes} min`} at ${settings.wpm} wpm`;

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const stored = (await chrome.storage.local.get({ [STORAGE_KEY]: DEFAULT_SETTINGS })) as Record<
        string,
        Partial<TypingSettings> | undefined
      >;

      const merged: TypingSettings = {
        ...DEFAULT_SETTINGS,
        ...stored[STORAGE_KEY]
      };

      if (merged.breakMaxSeconds < merged.breakMinSeconds) {
        merged.breakMaxSeconds = merged.breakMinSeconds;
      }

      if (cancelled) return;
      // The popup always runs Bot; Override comes only from its keybind.
      setSettings({ ...merged, overrideKeys: false });
      // A saved value that differs from what the text would give was dragged by hand, so keep it pinned.
      if (merged.text.trim()) {
        const auto = autoFor(merged.text);
        setManual(new Set(AUTO_KEYS.filter((key) => merged[key] !== auto[key])));
      }
      loaded.current = true;

      void refreshStatus();
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    void chrome.storage.local.set({ [STORAGE_KEY]: settings });
  }, [settings]);

  useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!tab?.id) return;
      const key = `title_played_${tab.id}`;
      chrome.storage.session.get(key).then(r => {
        if (!r[key]) {
          chrome.storage.session.set({ [key]: true });
          setTitleLen(0);
        }
      });
    });
  }, []);

  useEffect(() => {
    if (titleLen >= TITLE.length) return;
    const t = setTimeout(() => setTitleLen(l => l + 1), 55);
    return () => clearTimeout(t);
  }, [titleLen]);

  const sendToActiveTab = useCallback(
    async (
      message: TypingMessage,
      reportErrors = true
    ): Promise<TypingResponse | null> => {
      const fail = (detail: string) => {
        if (!reportErrors) return;
        setStatusDetail(detail);
        setStatusState("error");
      };

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab?.id) {
        fail("No active tab to type into.");
        return null;
      }

      const isDocs = tab.url?.startsWith("https://docs.google.com/document/");
      let frameId: number | undefined = isDocs ? 0 : undefined;

      if (!isDocs) {
        const res = (await chrome.runtime.sendMessage({
          type: "GET_TARGET_FRAME",
          tabId: tab.id
        })) as TargetFrameResponse | undefined;

        if (res?.frameId == null) {
          fail("Click into a text box on the page, then press Start.");
          return null;
        }
        frameId = res.frameId;
      }

      try {
        return (await chrome.tabs.sendMessage(
          tab.id,
          message,
          frameId != null ? { frameId } : undefined
        )) as TypingResponse;
      } catch {
        fail("Reload the page so the extension can attach, then try again.");
        return null;
      }
    },
    []
  );

  const refreshStatus = useCallback(async () => {
    // Status polls must not paint an error. A missing target or a blip while
    // a run is in progress used to flip the bar red and stop the live updates.
    const response = await sendToActiveTab({ type: "GET_STATUS" }, false);
    if (!response) return;
    setStatusDetail(response.status.detail);
    setStatusState(stateForStatus(response.status, "idle"));
    setResumable(Boolean(response.status.resumable) && !response.status.running);
  }, [sendToActiveTab]);

  useEffect(() => {
    if (statusState !== "running") return;
    const id = setInterval(() => void refreshStatus(), 500);
    return () => clearInterval(id);
  }, [statusState, refreshStatus]);

  const onStart = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!settings.text.trim()) {
        setStatusDetail("Paste some text into the extension first.");
        setStatusState("error");
        return;
      }

      let payload = settings;
      if (settings.breakMaxSeconds < settings.breakMinSeconds) {
        payload = { ...settings, breakMaxSeconds: settings.breakMinSeconds };
        setSettings(payload);
      }

      setResumable(false);

      const response = await sendToActiveTab({ type: "START_TYPING", payload: { ...payload, startAt } });
      if (!response) return;

      setStatusDetail(response.status.detail);
      setStatusState(stateForStatus(response.status, "done"));

      if (response.ok) {
        window.close();
      }
    },
    [settings, sendToActiveTab, startAt]
  );

  const onRestart = useCallback(async () => {
    const response = await sendToActiveTab({ type: "RESTART_TYPING", payload: { ...settings, startAt } });
    if (!response) return;
    setResumable(false);
    setStatusDetail(response.status.detail);
    setStatusState(stateForStatus(response.status, "done"));
    if (response.ok) window.close();
  }, [settings, sendToActiveTab, startAt]);

  const onStop = useCallback(async () => {
    const response = await sendToActiveTab({ type: "STOP_TYPING" });
    if (!response) {
      setStatusDetail("Stopped locally.");
      setStatusState("idle");
      setResumable(false);
      return;
    }
    setStatusDetail(response.status.detail);
    setStatusState("idle");
    setResumable(Boolean(response.status.resumable) && !response.status.running);
  }, [sendToActiveTab]);

  const onResume = useCallback(async () => {
    const response = await sendToActiveTab({ type: "RESUME_TYPING", payload: { ...settings } });
    if (!response) return;

    setStatusDetail(response.status.detail);
    setStatusState(stateForStatus(response.status, "done"));

    if (!response.status.resumable) {
      setResumable(false);
    }

    if (response.ok) {
      window.close();
    }
  }, [settings, sendToActiveTab]);

  const onDiagnostics = useCallback(async () => {
    const response = await sendToActiveTab({ type: "RUN_DIAGNOSTICS" });
    if (!response) return;
    setResumable(false);
    setStatusDetail(response.status.detail);

    setStatusState(stateForStatus(response.status, "done"));
    if (response.ok) window.close();
  }, [sendToActiveTab]);

  const update = <K extends keyof TypingSettings>(key: K, value: TypingSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const updateManual = (key: AutoKey, value: number) => {
    setManual((prev) => new Set(prev).add(key));
    update(key, value);
  };

  // Runs on typing or pasting only, so values saved from a past session are left alone on open.
  const updateText = (text: string) => {
    const auto = autoFor(text);
    setGlide(pasted.current);
    pasted.current = false;
    const pins = freshPaste.current ? new Set<AutoKey>() : manual;
    if (freshPaste.current) {
      freshPaste.current = false;
      setManual(pins);
    }
    setSettings((prev) => {
      const next = { ...prev, text };
      for (const key of AUTO_KEYS) if (!pins.has(key)) next[key] = auto[key];
      next.breakMaxSeconds = Math.max(next.breakMaxSeconds, next.breakMinSeconds);
      return next;
    });
  };

  const hasText = settings.text.trim() !== "";

  // Show saved or reset text in the page editor. Skipped when the editor itself made the change.
  useEffect(() => {
    const el = editor.current;
    if (!el || settings.text === lastEmitted.current) return;
    el.innerHTML = markedToHtml(settings.text);
    lastEmitted.current = settings.text;
  }, [settings.text]);

  // Light up B, I, U for the formatting at the caret, like the Docs toolbar.
  useEffect(() => {
    document.execCommand("defaultParagraphSeparator", false, "div");
    const onSelect = () => {
      if (!editor.current?.contains(document.getSelection()?.anchorNode ?? null)) return;
      setActive({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        underline: document.queryCommandState("underline")
      });
    };
    document.addEventListener("selectionchange", onSelect);
    return () => document.removeEventListener("selectionchange", onSelect);
  }, []);

  // Highlight the Start from word in the page editor, and scroll to it when the slider moved.
  useEffect(() => {
    const el = editor.current;
    const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (!el) return;
    const at = domWordStarts(el)[startWordShown - 1];
    if (!at || startWordShown === 1) {
      highlights?.delete("start-from");
      return;
    }
    const range = document.createRange();
    range.setStart(at[0], at[1]);
    range.setEnd(at[0], Math.min(at[0].textContent?.length ?? 0, at[1] + (/^\S+/.exec(at[0].textContent?.slice(at[1]) ?? "")?.[0].length ?? 1)));
    if (typeof Highlight !== "undefined") highlights?.set("start-from", new Highlight(range));
    if (scrollToStart.current) {
      scrollToStart.current = false;
      const canvas = el.closest(".doc-canvas");
      const r = range.getBoundingClientRect();
      if (canvas && r.height) {
        const c = canvas.getBoundingClientRect();
        if (r.top < c.top || r.bottom > c.bottom) canvas.scrollTop += r.top - c.top - c.height / 3;
      }
    }
  }, [startWordShown, settings.text]);

  const startFromCursor = () => {
    const sel = document.getSelection();
    const el = editor.current;
    if (!el || !sel?.rangeCount || !el.contains(sel.anchorNode)) return;
    const caret = sel.getRangeAt(0);
    // The word the caret is in (or just after): the last word start at or before the caret.
    const before = domWordStarts(el).filter(([node, offset]) => caret.comparePoint(node, offset) <= 0).length;
    setStartWord(Math.max(1, before));
  };

  const emitEditor = () => {
    if (!editor.current) return;
    const text = editorToMarked(editor.current);
    lastEmitted.current = text;
    updateText(text);
  };

  // Close an open color menu on a click anywhere else.
  useEffect(() => {
    if (!palette) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".color-tool")) setPalette(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [palette]);

  const applyColor = (kind: ColorKind, hex: string | null) => {
    editor.current?.focus();
    document.execCommand("styleWithCSS", false, "true");
    document.execCommand(kind === "color" ? "foreColor" : "hiliteColor", false, hex ?? (kind === "color" ? "#000000" : "transparent"));
    document.execCommand("styleWithCSS", false, "false");
    if (hex) setLastColor((c) => ({ ...c, [kind]: hex }));
    setPalette(null);
    emitEditor();
  };

  const applyFormat = (kind: FormatKind) => {
    editor.current?.focus();
    document.execCommand(kind);
    setActive((a) => ({ ...a, [kind]: document.queryCommandState(kind) }));
    emitEditor();
  };

  return (
    <main className="shell">
      <header className="hero">
        <h1 className="title">
          {TITLE.slice(0, Math.min(titleLen, TITLE_SPLIT))}
          {titleLen > TITLE_SPLIT ? <em>{TITLE.slice(TITLE_SPLIT, titleLen)}</em> : null}
          {titleLen < TITLE.length && <span className="title-cursor" />}
        </h1>
        <p className="subcopy subcopy--line">Paste your text, click where it should go, press <kbd>START</kbd>.</p>
      </header>

      <section className="status" data-state={statusState}>
        {statusDetail}
      </section>

      <form className="panel" onSubmit={onStart}>
        <div className="text-block">
          <span className="text-block__label" id="text-label">Text to type</span>
          <div className="doc">
            <div className="doc-toolbar" role="toolbar" aria-label="Formatting">
              <span className="doc-font" aria-hidden="true">Arial</span>
              <span className="doc-size" aria-hidden="true">11</span>
              <span className="doc-sep" aria-hidden="true" />
              {FORMATS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`fmt-btn fmt-btn--${kind}`}
                  aria-label={kind[0].toUpperCase() + kind.slice(1)}
                  aria-pressed={active[kind]}
                  title={`${kind[0].toUpperCase()}${kind.slice(1)} (${MOD}+${kind[0].toUpperCase()})`}
                  // Keep the text selection when the button is pressed.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyFormat(kind)}
                >
                  {kind[0].toUpperCase()}
                </button>
              ))}
              <span className="doc-sep" aria-hidden="true" />
              {(["color", "highlight"] as const).map((kind) => (
                <div key={kind} className="color-tool" onKeyDown={(e) => e.key === "Escape" && setPalette(null)}>
                  <button
                    type="button"
                    className={`fmt-btn fmt-btn--${kind}`}
                    aria-label={kind === "color" ? "Text color" : "Highlight color"}
                    title={kind === "color" ? "Text color" : "Highlight color"}
                    aria-haspopup="true"
                    aria-expanded={palette === kind}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setPalette(palette === kind ? null : kind)}
                  >
                    <span className="color-glyph" aria-hidden="true">{kind === "color" ? "A" : "\u270e"}</span>
                    <span className="color-bar" aria-hidden="true" style={{ background: lastColor[kind] }} />
                  </button>
                  {palette === kind && (
                    <div className="color-menu" role="group" aria-label={kind === "color" ? "Text colors" : "Highlight colors"}>
                      <button type="button" className="color-reset" onMouseDown={(e) => e.preventDefault()} onClick={() => applyColor(kind, null)}>
                        {kind === "color" ? "Reset" : "None"}
                      </button>
                      <div className="color-grid">
                        {DOCS_PALETTE.map((row, r) =>
                          row.map((hex, c) => (
                            <button
                              key={hex}
                              type="button"
                              className={`color-swatch${r === 1 ? " color-swatch--gap" : ""}`}
                              style={{ background: hex }}
                              aria-label={colorName(r, c)}
                              title={colorName(r, c)}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => applyColor(kind, hex)}
                            />
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="doc-canvas" onMouseDown={(e) => {
              // Clicking the grey around the page puts the caret in the page, like Docs.
              if (e.target === e.currentTarget) { e.preventDefault(); editor.current?.focus(); }
            }}>
              <div
                ref={editor}
                id="text"
                className="doc-page"
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                aria-labelledby="text-label"
                spellCheck
                data-placeholder="Paste the text you want typed into any text box..."
                onInput={emitEditor}
                onPaste={(e) => {
                  const t = e.currentTarget;
                  pasted.current = true;
                  const sel = document.getSelection()?.toString() ?? "";
                  freshPaste.current = !t.textContent || sel.trim() === (t.textContent ?? "").trim();
                  // Always insert clean: rich pastes keep bold, italic and underline, nothing else.
                  e.preventDefault();
                  const marked = htmlToMarked(e.clipboardData.getData("text/html"));
                  if (marked !== null) document.execCommand("insertHTML", false, markedToHtml(marked));
                  else document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
                }}
                onKeyDown={(e) => {
                  // Tab types a tab. Shift+Tab still moves focus out of the page.
                  if (e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault();
                    document.execCommand("insertText", false, "\t");
                  }
                  // Cmd/Ctrl+B, I, U format here instead of opening browser shortcuts (bookmarks in Zen).
                  const kind = FORMAT_KEYS[e.key.toLowerCase()];
                  if (kind && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
                    e.preventDefault();
                    applyFormat(kind);
                  }
                }}
              />
            </div>
          </div>
        </div>

        <div className="run">
          <p className="run__hint">
            Bot types on its own. Your Override keybind lets you type the rest yourself from the same letter, anytime.
          </p>

          {wordStarts.length > 1 && (
            <>
              <MixRow id="start" label="Start from" unit={`/${wordStarts.length}`} min={1} max={wordStarts.length} value={startWordShown} onChange={(v) => { setStartWord(v); scrollToStart.current = true; }} />
              <div className="run__from">
                <span className="run__hint">
                  {startWordShown === 1 ? "From the beginning" : `From “${preview}”`}
                </span>
                <button
                  type="button"
                  className="run__link"
                  title="Start from the word your cursor is in"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={startFromCursor}
                >
                  From cursor
                </button>
              </div>
            </>
          )}

          {hasText && <p className="run__hint run__estimate">{estimate}</p>}
        </div>

        <div className="actions">
          <button type="submit" className="button button--primary">
            Start
          </button>
          <button type="button" className="button button--ghost" disabled={statusState !== "running"} onClick={() => void onStop()}>
            Stop
          </button>
          <button type="button" className="button button--ghost" disabled={!resumable || statusState === "running"} onClick={() => void onResume()}>
            Resume
          </button>
        </div>
        <div className="actions actions--small">
          <button
            type="button"
            className="button button--ghost"
            title="Erase what this run typed, then start again"
            disabled={!(statusState === "running" || resumable)}
            onClick={() => void onRestart()}
          >
            Restart
          </button>
          <button type="button" className="button button--ghost" onClick={() => void onDiagnostics()}>
            Run Test
          </button>
        </div>

        <details className="options" open={optionsOpen} onToggle={(e) => setOptionsOpen(e.currentTarget.open)}>
          <summary>
            <span className="options__title">Options</span>
            <span className="options__sum">{settings.wpm} wpm, {settings.typoRate}% typos, breaks every {settings.breakFrequencySeconds}s{settings.longBreakEveryMinutes ? `, long break every ${settings.longBreakEveryMinutes} min` : ""}</span>
          </summary>
        <div className="mixer">

          {/* Speed */}
          <div className="mix-group">
            <div className="mix-group-hd">Speed</div>
            <MixRow id="wpm" label="Typing speed"  unit="wpm" min={20}  max={150} value={settings.wpm}          onChange={v => update("wpm", v)} />
            <MixRow id="sv"  label="Speed variance" unit="%"   min={0}   max={80}  value={settings.speedVariance} onChange={v => update("speedVariance", v)} />
          </div>

          {/* Breaks */}
          <div className="mix-group">
            <div className="mix-group-hd">Breaks</div>
            <MixRow id="bf"   label="Break frequency" unit="s"  min={15} max={180} step={5} value={settings.breakFrequencySeconds}  onChange={v => updateManual("breakFrequencySeconds", v)} autoConfig={hasText && !manual.has("breakFrequencySeconds")} glide={glide} />
            <MixRow id="bfv"  label="Frequency vary"  unit="%"  min={0}  max={100} step={5} value={settings.breakFrequencyVariance} onChange={v => update("breakFrequencyVariance", v)} />
            <MixRow id="bmin" label="Shortest break"  unit="s"  min={3}  max={20}           value={settings.breakMinSeconds}        onChange={v => update("breakMinSeconds", v)} />
            <MixRow id="bmax" label="Longest break"   unit="s" min={4}  max={25}           value={settings.breakMaxSeconds}       onChange={v => updateManual("breakMaxSeconds", v)} autoConfig={hasText && !manual.has("breakMaxSeconds")} glide={glide} />
            <MixRow id="lbe"  label="Long break every" unit={settings.longBreakEveryMinutes ? "min" : " (off)"} min={0} max={30} value={settings.longBreakEveryMinutes} onChange={v => update("longBreakEveryMinutes", v)} />
            <MixRow id="lbl"  label="Long break length" unit="min" min={0.5} max={10} step={0.5} value={settings.longBreakMinutes} onChange={v => update("longBreakMinutes", v)} />
          </div>

          {/* Natural Mistakes */}
          <div className="mix-group">
            <div className="mix-group-hd">Natural Mistakes</div>
            <MixRow id="typo" label="Typos"        unit="%" min={0} max={25} value={settings.typoRate}   onChange={v => update("typoRate", v)} />
            <MixRow id="fs"   label="False starts" unit="%" min={0} max={20} value={settings.detourRate} onChange={v => update("detourRate", v)} />
          </div>
        </div>

        </details>
      </form>

      <section className="keybinds" aria-label="Keybinds">
      <KeybindRow
        storageKey={HOTKEY_STORAGE_KEY}
        fallback={DEFAULT_HOTKEY}
        label="Bot"
        idleHint="Starts or stops Bot typing, popup closed"
      />
      <KeybindRow
        storageKey={OVERRIDE_HOTKEY_STORAGE_KEY}
        fallback={DEFAULT_OVERRIDE_HOTKEY}
        label="Override"
        idleHint="Takes over from Bot at the same letter, or stops"
      />

      </section>

      <footer className="popup-footer">
        <span className="footer-brand">Typing Assistant</span>
        <span className="popup-version">{VERSION_TAG}</span>
      </footer>

    </main>
  );
}