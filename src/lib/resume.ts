import type { TypingSettings } from "../types";

/** Resume positions are counted against LF-normalized text. */
export function normalizeResumeText(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/**
 * The saved cursor is valid only while the text is the same text.
 * Typing knobs (WPM, breaks, typos, …) are not part of that identity.
 */
export function isResumeTextCompatible(payloadText: string, savedText: string): boolean {
  return normalizeResumeText(payloadText) === normalizeResumeText(savedText);
}

export type ResumePayload = { text: string } & Partial<TypingSettings>;

/**
 * Knobs come from the popup when it sends them, so a settings change after
 * Stop takes effect on Resume. The saved text always wins — a newline
 * difference must not shift the resume index. With no payload, the saved
 * run's own settings continue unchanged.
 */
export function settingsForResume(
  saved: TypingSettings,
  payload: ResumePayload | undefined
): TypingSettings {
  return {
    ...saved,
    ...(payload ?? {}),
    text: normalizeResumeText(saved.text)
  };
}

/**
 * Resume's "is the editor still where we left it" check. Editors store a typed
 * newline or space in different forms (a <div>, <br>, nbsp, or a space in a
 * single-line field), so only the visible characters are compared.
 */
export function endsWithTypedText(current: string, expected: string): boolean {
  const visible = (s: string) => s.replace(/\s/g, "");
  return visible(current).endsWith(visible(expected));
}
