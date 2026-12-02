/** The keybind that starts or stops typing without opening the popup. */
export interface Hotkey {
  /** KeyboardEvent.code, the physical key. Option on a Mac changes `key` (Option+S is "ß") but not `code`. */
  code: string;
  alt: boolean;
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
}

export const HOTKEY_STORAGE_KEY = "typingAssistantHotkey";
export const DEFAULT_HOTKEY: Hotkey = { code: "KeyS", alt: true, shift: true, ctrl: false, meta: false };

/** The keybind that turns override keystrokes on or off (starting, resuming or stopping an override run). */
export const OVERRIDE_HOTKEY_STORAGE_KEY = "typingAssistantOverrideHotkey";
export const DEFAULT_OVERRIDE_HOTKEY: Hotkey = { code: "KeyO", alt: true, shift: true, ctrl: false, meta: false };

type KeyLike = Pick<KeyboardEvent, "code" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey">;

export function hotkeyFromEvent(e: KeyLike): Hotkey {
  return { code: e.code, alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey };
}

export function matchesHotkey(e: KeyLike, h: Hotkey): boolean {
  return e.code === h.code && e.altKey === h.alt && e.shiftKey === h.shift && e.ctrlKey === h.ctrl && e.metaKey === h.meta;
}

/** Shift alone is not enough: a plain or shifted letter would fire while the user types. */
export function hasModifier(h: Hotkey): boolean {
  return h.alt || h.ctrl || h.meta;
}

export function isHotkey(v: unknown): v is Hotkey {
  return !!v && typeof (v as Hotkey).code === "string" && (v as Hotkey).code !== "";
}

export function hotkeyLabel(h: Hotkey, mac: boolean): string {
  const key = h.code.replace(/^(Key|Digit|Numpad|Arrow)/, "");
  if (mac) {
    return [h.ctrl && "⌃", h.alt && "⌥", h.shift && "⇧", h.meta && "⌘"].filter(Boolean).join("") + key;
  }
  return [h.ctrl && "Ctrl", h.alt && "Alt", h.shift && "Shift", h.meta && "Win", key].filter(Boolean).join("+");
}
