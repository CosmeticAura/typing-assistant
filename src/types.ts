export interface TypingSettings {
  text: string;
  wpm: number;
  speedVariance: number;
  typoRate: number;
  detourRate: number;
  breakFrequencySeconds: number;
  breakFrequencyVariance: number;
  breakMinSeconds: number;
  breakMaxSeconds: number;
  /** Long breaks: about every this many minutes of typing (0 = off). */
  longBreakEveryMinutes: number;
  /** Long break length in minutes; each one lands randomly within 15% of it. */
  longBreakMinutes: number;
  /** Override keystrokes: each key you press types the next character of the text instead. */
  overrideKeys: boolean;
}

export interface TypingStatus {
  running: boolean;
  detail: string;
  /** Set when a run ended because Google Docs rejected the text we tried to insert. */
  failed?: boolean;
  /**
   * Set when a stopped run kept enough state to continue later: a Resume
   * request will continue from the last successfully typed character.
   */
  resumable?: boolean;
}

export type TypingMessage =
  /** startAt: index into the typed text (formatting markers removed) to begin from. */
  | { type: "START_TYPING"; payload: TypingSettings & { startAt?: number } }
  /** Stops any run, erases what that run typed, then starts again from startAt. */
  | { type: "RESTART_TYPING"; payload: TypingSettings & { startAt?: number } }
  | {
      /**
       * Echoes the popup's current settings. The content script refuses Resume
       * when the text changed, and otherwise continues with these knobs.
       */
      type: "RESUME_TYPING";
      payload: { text: string } & Partial<TypingSettings>;
    }
  | { type: "RUN_DIAGNOSTICS" }
  /** Switches a running run between Bot and Override at the exact letter it is on. ok is false when nothing changed. */
  | { type: "SET_MODE"; overrideKeys: boolean }
  | { type: "STOP_TYPING" }
  | { type: "GET_STATUS" };

export interface TypingResponse {
  ok: boolean;
  status: TypingStatus;
  error?: string;
}

export const DEFAULT_SETTINGS: TypingSettings = {
  text: "",
  wpm: 60,
  speedVariance: 30,
  typoRate: 3,
  detourRate: 3,
  breakFrequencySeconds: 55,
  breakFrequencyVariance: 30,
  breakMinSeconds: 3,
  breakMaxSeconds: 15,
  longBreakEveryMinutes: 0,
  longBreakMinutes: 1,
  overrideKeys: false
};

// ---- Frame targeting (background service worker) ----

/**
 * With `all_frames` injection every frame runs a content script. The background
 * service worker tracks which frame last focused an editable so the popup can
 * send typing commands to the right one (e.g. the cross-origin Packback iframe).
 */
export type FrameMessage =
  | { type: "EDITABLE_FOCUSED" }
  | { type: "GET_TARGET_FRAME"; tabId: number }
  /** A keybind was pressed in this tab: start, resume or stop typing. `override` forces override keystrokes on. */
  | { type: "HOTKEY"; override?: boolean };

export interface TargetFrameResponse {
  frameId: number | null;
}
