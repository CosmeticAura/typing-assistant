import { selectTargetFrame, type FrameFocus } from "~/lib/frame-select";
import { DEFAULT_SETTINGS, type FrameMessage, type TargetFrameResponse, type TypingMessage, type TypingResponse, type TypingSettings } from "~/types";

/**
 * Frame-target registry.
 *
 * Every frame's content script reports when it focuses an editable. The popup
 * then asks which frame in the active tab should receive typing commands — the
 * most recently focused one — so a command reaches the exact editor the user
 * clicked into, even when it lives in a cross-origin iframe.
 */

// tabId -> (frameId -> last editable-focus timestamp)
const focusByTab = new Map<number, Map<number, number>>();
let lastHotkey = 0;

chrome.runtime.onMessage.addListener((message: FrameMessage, sender, sendResponse) => {
  if (!message || typeof message !== "object" || !("type" in message)) {
    return;
  }

  if (message.type === "EDITABLE_FOCUSED") {
    const tabId = sender.tab?.id;
    if (tabId == null || sender.frameId == null) {
      return;
    }
    const frames = focusByTab.get(tabId) ?? new Map<number, number>();
    frames.set(sender.frameId, Date.now());
    focusByTab.set(tabId, frames);
    return;
  }

  if (message.type === "HOTKEY") {
    // A Docs key can reach us from both the inner frame and the page that hooks it.
    if (Date.now() - lastHotkey < 400) return;
    lastHotkey = Date.now();
    void toggleFromHotkey(message.override === true).catch(() => {});
    return;
  }

  if (message.type === "GET_TARGET_FRAME") {
    const frames = focusByTab.get(message.tabId);
    const focuses: FrameFocus[] = frames
      ? [...frames].map(([frameId, ts]) => ({ frameId, ts }))
      : [];
    const response: TargetFrameResponse = { frameId: selectTargetFrame(focuses) };
    sendResponse(response);
    return;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  focusByTab.delete(tabId);
});

// A same-tab navigation destroys every frame we had recorded, so drop the tab's
// stale frame targets the moment it starts loading a new page. Without this, the
// popup could route a command to a frameId that no longer exists until the user
// happens to focus a fresh editable. `changeInfo.status` needs no `tabs`
// permission (only url/title/favIconUrl do), so this stays permission-free.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    focusByTab.delete(tabId);
  }
});

// ---- Keybind: start, resume or stop typing with the popup closed ----

const SETTINGS_KEY = "typingAssistantSettings";

function badge(text: string, why = "") {
  void chrome.action.setBadgeBackgroundColor({ color: "#1A8CFF" }).catch(() => {});
  void chrome.action.setBadgeText({ text }).catch(() => {});
  void chrome.action.setTitle({ title: why ? `Typing Assistant: ${why}` : "Typing Assistant" }).catch(() => {});
}

async function toggleFromHotkey(override: boolean) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id == null) return;
  const tabId = tab.id;
  // Docs is driven from the top frame, which reaches into the editor frame itself. Same rule as the popup.
  const frames = focusByTab.get(tabId);
  const frameId = tab.url?.startsWith("https://docs.google.com/document/")
    ? 0
    : (selectTargetFrame(frames ? [...frames].map(([frameId, ts]) => ({ frameId, ts })) : []) ?? 0);
  const send = (m: TypingMessage) =>
    (chrome.tabs.sendMessage(tabId, m, { frameId }) as Promise<TypingResponse | undefined>).catch(() => undefined);

  const now = await send({ type: "GET_STATUS" });
  if (!now) return badge("!", "reload this page, then try again");
  if (now.status.running) {
    await send({ type: "STOP_TYPING" });
    return badge("");
  }

  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as Partial<TypingSettings> | undefined;
  // The override keybind always runs in override mode; the normal one follows the popup switch.
  const settings: TypingSettings = { ...DEFAULT_SETTINGS, ...stored, ...(override ? { overrideKeys: true } : {}) };
  let started: TypingResponse | undefined;
  if (now.status.resumable) {
    started = await send({ type: "RESUME_TYPING", payload: settings });
  } else {
    if (!settings.text.trim()) return badge("!", "paste text into the popup first");
    started = await send({ type: "START_TYPING", payload: settings });
  }
  if (!started?.ok) return badge("!", started?.error ?? "could not start");

  badge("ON", "typing");
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = await send({ type: "GET_STATUS" });
    if (!s?.status.running) return badge(s?.status.failed ? "!" : "", s?.status.failed ? s.status.detail : "");
  }
}

// Chrome leaves tabs that were open before an install or reload without content scripts until they
// reload. Firefox injects into them itself, so doing it there would run the typer twice.
if (process.env.PLASMO_BROWSER !== "firefox") {
  chrome.runtime.onInstalled.addListener(() => {
    const files = chrome.runtime.getManifest().content_scripts?.flatMap((c) => c.js ?? []) ?? [];
    void chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).then((tabs) => {
      for (const t of tabs) {
        if (t.id != null) void chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files }).catch(() => {});
      }
    });
  });
}
