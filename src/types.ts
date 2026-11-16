export interface DripwriterSettings {
  text: string;
  wpm: number;
  speedVariance: number;
  typoRate: number;
  detourRate: number;
  breakFrequencySeconds: number;
  breakFrequencyVariance: number;
  breakMinSeconds: number;
  breakMaxSeconds: number;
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

export type DripwriterMessage =
  | { type: "START_DRIP"; payload: DripwriterSettings }
  | {
      /**
       * Echoes the popup's current settings. The content script refuses Resume
       * when the text changed, and otherwise continues with these knobs.
       */
      type: "RESUME_DRIP";
      payload: { text: string } & Partial<DripwriterSettings>;
    }
  | { type: "RUN_DIAGNOSTICS" }
  | { type: "STOP_DRIP" }
  | { type: "GET_STATUS" };

export interface DripwriterResponse {
  ok: boolean;
  status: TypingStatus;
  error?: string;
}

export const DEFAULT_SETTINGS: DripwriterSettings = {
  text: "",
  wpm: 60,
  speedVariance: 30,
  typoRate: 3,
  detourRate: 3,
  breakFrequencySeconds: 55,
  breakFrequencyVariance: 30,
  breakMinSeconds: 3,
  breakMaxSeconds: 15
};

// ---- Frame targeting (background service worker) ----

/**
 * With `all_frames` injection every frame runs a content script. The background
 * service worker tracks which frame last focused an editable so the popup can
 * send typing commands to the right one (e.g. the cross-origin Packback iframe).
 */
export type FrameMessage =
  | { type: "EDITABLE_FOCUSED" }
  | { type: "GET_TARGET_FRAME"; tabId: number };

export interface TargetFrameResponse {
  frameId: number | null;
}
