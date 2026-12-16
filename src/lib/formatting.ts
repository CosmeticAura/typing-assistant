/**
 * Formatting lives in the popup text as plain markers: **bold**, *italic*,
 * __underline__, {color:#rrggbb}...{/color} and {highlight:#rrggbb}...{/highlight}. The typer strips them
 * and presses the editor's shortcut
 * (Cmd/Ctrl+B, I, U) or picks the color at the right spots instead.
 *
 * The parser is free of DOM APIs so it can be unit tested. htmlToMarked needs
 * DOMParser and only runs in the popup.
 */

export type FormatKind = "bold" | "italic" | "underline";
/** Paragraph actions: alignment of the current paragraph, or a page break. Written as [center], [right] or [page break] at the start of a line. */
export type BlockKind = "left" | "center" | "right" | "pagebreak";
const LINE_TAGS: Record<string, BlockKind> = { "[center]": "center", "[right]": "right" };
const PAGE_BREAK = "[page break]";

export const MARKERS: Record<FormatKind, string> = {
  bold: "**",
  italic: "*",
  underline: "__"
};

const KINDS: FormatKind[] = ["bold", "italic", "underline"];

/** Text color and highlight: {color:#rrggbb}text{/color}, {highlight:#rrggbb}text{/highlight}. null means default (black text, no highlight). */
export type ColorKind = "color" | "highlight";
export interface ColorChange {
  kind: ColorKind;
  value: string | null;
}
const COLOR_KINDS: ColorKind[] = ["color", "highlight"];
const COLOR_OPEN = /^\{(color|highlight):(#[0-9a-f]{6})\}/i;
const COLOR_CLOSE = /^\{\/(color|highlight)\}/;

/** Google Docs' color picker, row by row: grays, bright, then light 3 to dark 3. Every color is snapped to one of these. */
export const DOCS_PALETTE: string[][] = [
  ["#000000", "#434343", "#666666", "#999999", "#b7b7b7", "#cccccc", "#d9d9d9", "#efefef", "#f3f3f3", "#ffffff"],
  ["#980000", "#ff0000", "#ff9900", "#ffff00", "#00ff00", "#00ffff", "#4a86e8", "#0000ff", "#9900ff", "#ff00ff"],
  ["#e6b8af", "#f4cccc", "#fce5cd", "#fff2cc", "#d9ead3", "#d0e0e3", "#c9daf8", "#cfe2f3", "#d9d2e9", "#ead1dc"],
  ["#dd7e6b", "#ea9999", "#f9cb9c", "#ffe599", "#b6d7a8", "#a2c4c9", "#a4c2f4", "#9fc5e8", "#b4a7d6", "#d5a6bd"],
  ["#cc4125", "#e06666", "#f6b26b", "#ffd966", "#93c47d", "#76a5af", "#6d9eeb", "#6fa8dc", "#8e7cc3", "#c27ba0"],
  ["#a61c00", "#cc0000", "#e69138", "#f1c232", "#6aa84f", "#45818e", "#3c78d8", "#3d85c6", "#674ea7", "#a64d79"],
  ["#85200c", "#990000", "#b45f06", "#bf9000", "#38761d", "#134f5c", "#1155cc", "#0b5394", "#351c75", "#741b47"],
  ["#5b0f00", "#660000", "#783f04", "#7f6000", "#274e13", "#0c343d", "#1c4587", "#073763", "#20124d", "#4c1130"]
];
const PALETTE = DOCS_PALETTE.flat();

/** "#abc", "#aabbcc", "rgb(1, 2, 3)" or "rgba(1, 2, 3, 1)" to [r, g, b]; null for transparent or anything unknown. */
export function parseCssColor(css: string): [number, number, number] | null {
  const c = css.trim().toLowerCase();
  let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(c);
  if (m) return [m[1], m[2], m[3]].map((h) => parseInt(h + h, 16)) as [number, number, number];
  m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(c);
  if (m) return [m[1], m[2], m[3]].map((h) => parseInt(h, 16)) as [number, number, number];
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(c);
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null; // fully transparent
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The nearest Docs palette color, as #rrggbb. */
export function nearestPreset(rgb: [number, number, number]): string {
  let best = PALETTE[0];
  let bestDist = Infinity;
  for (const hex of PALETTE) {
    const p = parseCssColor(hex)!;
    const d = (p[0] - rgb[0]) ** 2 + (p[1] - rgb[1]) ** 2 + (p[2] - rgb[2]) ** 2;
    if (d < bestDist) [best, bestDist] = [hex, d];
  }
  return best;
}

/**
 * A CSS color from a paste or the editor as a Docs preset, or null when it should stay default.
 * shortcut: near-black and near-white text and near-white highlights count as default, because web pages
 * color all their text; a page that really wants dark gray text loses it.
 */
export function presetFor(kind: ColorKind, css: string): string | null {
  const rgb = parseCssColor(css);
  if (!rgb) return null;
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  const gray = max - min <= 0x20;
  if (kind === "color" && gray && (max <= 0x55 || min >= 0xe0)) return null;
  if (kind === "highlight" && min >= 0xf0) return null;
  return nearestPreset(rgb);
}

export interface ParsedFormatting {
  /** The text that actually gets typed. */
  plain: string;
  /** toggles.get(i) are pressed before plain[i]; toggles.get(plain.length) after the last character. */
  toggles: Map<number, FormatKind[]>;
  /** blocks.get(i) run before plain[i] (and before its toggles). */
  blocks: Map<number, BlockKind[]>;
  /** colors.get(i) are applied before plain[i], in order; colors.get(plain.length) after the last character. */
  colors: Map<number, ColorChange[]>;
}

/** shiftPastSpace: move toggles before whitespace (needed by the Docs typer). The editor display turns it off. */
export function parseFormatting(source: string, shiftPastSpace = true, keepLineTags = false): ParsedFormatting {
  let plain = "";
  const on: Record<FormatKind, boolean> = { bold: false, italic: false, underline: false };
  const toggles = new Map<number, FormatKind[]>();
  const blocks = new Map<number, BlockKind[]>();
  const colors = new Map<number, ColorChange[]>();
  const current: Record<ColorKind, string | null> = { color: null, highlight: null };
  const block = (kind: BlockKind) => blocks.set(plain.length, [...(blocks.get(plain.length) ?? []), kind]);
  let aligned = false;

  // Docs pastes a lone space together with the next character, so a toggle must
  // never sit right after whitespace. Press it before the whitespace run instead.
  const position = () => {
    let at = plain.length;
    while (shiftPastSpace && at > 0 && /[ \t]/.test(plain[at - 1])) at -= 1;
    return at;
  };
  const toggle = (kind: FormatKind) => {
    on[kind] = !on[kind];
    const at = position();
    toggles.set(at, [...(toggles.get(at) ?? []), kind]);
  };
  const setColor = (kind: ColorKind, value: string | null) => {
    if (current[kind] === value) return;
    current[kind] = value;
    const at = position();
    colors.set(at, [...(colors.get(at) ?? []), { kind, value }]);
  };

  for (let i = 0; i < source.length; ) {
    if (!keepLineTags && (i === 0 || source[i - 1] === "\n")) {
      const tag = Object.keys(LINE_TAGS).find((t) => source.startsWith(t, i));
      if (tag) {
        block(LINE_TAGS[tag]);
        aligned = true;
        i += tag.length;
        continue;
      }
      if (source.startsWith(PAGE_BREAK, i) && /^\n?$|^\n/.test(source.slice(i + PAGE_BREAK.length, i + PAGE_BREAK.length + 1))) {
        block("pagebreak");
        i += PAGE_BREAK.length + (source[i + PAGE_BREAK.length] === "\n" ? 1 : 0);
        continue;
      }
    }
    if (source[i] === "\n" && aligned) {
      // An aligned paragraph ends here: the next one starts left-aligned again.
      plain += "\n";
      i += 1;
      block("left");
      aligned = false;
    } else if (source[i] === "{" && (COLOR_OPEN.test(source.slice(i, i + 20)) || COLOR_CLOSE.test(source.slice(i, i + 13)))) {
      const open = COLOR_OPEN.exec(source.slice(i, i + 20));
      const close = COLOR_CLOSE.exec(source.slice(i, i + 13));
      if (open) setColor(open[1] as ColorKind, open[2].toLowerCase());
      else setColor(close![1] as ColorKind, null);
      i += (open ?? close)![0].length;
    } else if (source.startsWith("**", i)) {
      toggle("bold");
      i += 2;
    } else if (source.startsWith("__", i)) {
      toggle("underline");
      i += 2;
    } else if (source[i] === "*" && isItalicMarker(source, i, on.italic)) {
      toggle("italic");
      i += 1;
    } else {
      plain += source[i];
      i += 1;
    }
  }

  // An unclosed marker still gets switched off, so the editor is not left bold.
  for (const kind of KINDS) if (on[kind]) toggle(kind);
  for (const kind of COLOR_KINDS) setColor(kind, null);

  return { plain, toggles, blocks, colors };
}

/** A single * is italic only when it hugs a word, so "5 * 3" and "* item" stay literal. */
function isItalicMarker(source: string, i: number, open: boolean) {
  if (open) return i > 0 && /\S/.test(source[i - 1]);
  return /\S/.test(source[i + 1] ?? "") && /\S\*/.test(source.slice(i + 1));
}

/**
 * Turns pasted HTML (Google Docs, Word, web pages, AI chats) into marked text.
 * Returns null when the paste has no bold, italic, underline or color, so the plain paste can go through.
 */
export function htmlToMarked(html: string): string | null {
  const { text, found } = domToMarked(new DOMParser().parseFromString(html, "text/html").body, false);
  return found ? text.replace(/\n{3,}/g, "\n\n").replace(/^[ \n]+|\s+$/g, "") : null; // keeps a leading tab (indented first paragraph)
}

/** The popup's page editor holds real formatting; this reads it back as marked text, keeping spaces and tabs. */
export function editorToMarked(root: HTMLElement): string {
  return domToMarked(root, true).text.replace(/\n+$/, "");
}

/**
 * Walks the children of root. keepSpace=false collapses whitespace like a web page does (pastes);
 * keepSpace=true keeps it as typed (the page editor uses white-space: pre-wrap).
 */
function domToMarked(root: Node, keepSpace: boolean): { text: string; found: boolean } {
  let out = "";
  let found = false;
  // Set right after a list marker: the <p> inside a Docs <li> must not push its text onto a new line.
  let afterMarker = false;
  const state: Style = { bold: false, italic: false, underline: false, color: null, highlight: null };

  const setState = (want: Style) => {
    // Close in reverse so markers nest cleanly, then open what is newly on.
    for (const kind of [...KINDS].reverse()) {
      if (state[kind] && !want[kind]) {
        // Close before trailing whitespace: "*word *" would not read as italic and the * would be typed.
        const tail = /\s*$/.exec(out)![0];
        out = out.slice(0, out.length - tail.length) + MARKERS[kind] + tail;
        state[kind] = false;
      }
    }
    // Colors end before the trailing whitespace too, and before any new marker opens.
    for (const kind of COLOR_KINDS) {
      if (state[kind] && !want[kind]) {
        const tail = /\s*$/.exec(out)![0];
        out = out.slice(0, out.length - tail.length) + `{/${kind}}` + tail;
        state[kind] = null;
      }
    }
    for (const kind of KINDS) {
      if (!state[kind] && want[kind]) {
        out += MARKERS[kind];
        state[kind] = true;
        found = true;
      }
    }
    for (const kind of COLOR_KINDS) {
      if (want[kind] && state[kind] !== want[kind]) {
        out += `{${kind}:${want[kind]}}`;
        state[kind] = want[kind];
        found = true;
      }
    }
  };

  const emit = (text: string, want: Style) => {
    // Leading whitespace goes before any new marker, so an opening marker always hugs a word.
    const lead = /^\s*/.exec(text)![0];
    if (!afterMarker) out += lead;
    text = text.slice(lead.length);
    if (!text) return;
    afterMarker = false;
    setState(want);
    out += text;
  };

  const closeAll = () => setState(PLAIN);

  const walk = (node: Node, inherited: Style, listDepth: number, pre = false) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? "";
      // Google Docs marks its text white-space: pre-wrap, which is how its tabs survive a paste.
      emit(keepSpace || pre ? raw.replace(/\u00a0/g, " ") : raw.replace(/\s+/g, " "), inherited);
      return;
    }
    if (!(node instanceof HTMLElement)) return;

    const tag = node.tagName;
    if (tag === "BR") {
      closeAll();
      out += "\n";
      return;
    }
    if (tag === "STYLE" || tag === "SCRIPT") return;

    const style = node.style;
    const weight = style.fontWeight;
    const want = { ...inherited };
    if (tag === "B" || tag === "STRONG" || /^h[1-6]$/i.test(tag)) want.bold = true;
    // Docs wraps every paste in <b style="font-weight:normal">, so an explicit weight wins.
    if (weight) want.bold = weight === "bold" || Number(weight) >= 600;
    if (tag === "I" || tag === "EM") want.italic = true;
    if (style.fontStyle) want.italic = style.fontStyle === "italic";
    if (tag === "U") want.underline = true;
    if (style.textDecoration || style.textDecorationLine) {
      want.underline = /underline/.test(style.textDecoration + style.textDecorationLine);
    }
    const fontColor = tag === "FONT" ? node.getAttribute("color") : null;
    if (style.color || fontColor) want.color = presetFor("color", style.color || fontColor!);
    // Only inline backgrounds count as a highlight: a page's colored boxes and table cells are not.
    if (tag === "MARK") want.highlight = presetFor("highlight", style.backgroundColor || "#ffff00");
    else if (style.backgroundColor && !/^(P|DIV|H[1-6]|LI|UL|OL|TR|TD|TH|TABLE|BLOCKQUOTE|BODY|SECTION|ARTICLE|PRE)$/.test(tag)) {
      want.highlight = presetFor("highlight", style.backgroundColor);
    }

    if (tag === "HR") {
      // Docs copies a page break as a hidden <hr style="page-break-before:always">.
      if (/always|page/.test(style.pageBreakBefore + style.breakBefore)) {
        startLine();
        out += PAGE_BREAK + "\n";
        found = true;
      }
      return;
    }

    const block = /^(P|DIV|H[1-6]|LI|UL|OL|TR|BLOCKQUOTE)$/.test(tag);
    if (tag === "LI") {
      startLine();
      const ordered = node.parentElement?.tagName === "OL";
      // Docs copies nested bullets as one flat list with aria-level; other sites nest <ul>s.
      const level = (el: Element) => Number(el.getAttribute("aria-level")) || listDepth;
      const mine = level(node);
      let n = 1;
      for (let s = node.previousElementSibling; s?.tagName === "LI" && level(s) >= mine; s = s.previousElementSibling) if (level(s) === mine) n += 1;
      // Docs turns "1. " and "- " at the start of a line into a real list as it is typed.
      out += "  ".repeat(Math.max(0, mine - 1)) + (ordered ? `${n}. ` : "- ");
      afterMarker = true;
      found = true; // the plain-text paste drops the bullets, so use this one
    } else if (block) {
      startLine();
      const align = style.textAlign === "center" ? "[center]" : style.textAlign === "right" ? "[right]" : "";
      if (align && !keepSpace) {
        out += align;
        found = true;
      }
      // An indented first line (Docs "text-indent") is what a Tab at the start of a paragraph looks like.
      if (!keepSpace && parseFloat(style.textIndent) > 0) {
        out += "\t";
        found = true; // the plain-text paste would lose the indent, so use this one
      }
    }

    const depth = tag === "UL" || tag === "OL" ? listDepth + 1 : listDepth;
    const childPre = pre || /^(pre|pre-wrap|break-spaces)$/.test(style.whiteSpace);
    node.childNodes.forEach((child) => walk(child, want, depth, childPre));

    if (block) {
      afterMarker = false; // an empty <li> must not glue the next line onto it
      closeAll();
      if (tag !== "UL" && tag !== "OL") startLine();
    }
  };

  const startLine = () => {
    if (afterMarker) return;
    closeAll();
    if (!keepSpace) out = out.replace(/[ \t]+$/, "");
    if (out && !out.endsWith("\n")) out += "\n";
  };

  root.childNodes.forEach((child) => walk(child, PLAIN, 0));
  closeAll();

  return { text: out, found };
}

type Style = Record<FormatKind, boolean> & Record<ColorKind, string | null>;
const PLAIN: Style = { bold: false, italic: false, underline: false, color: null, highlight: null };

const TAGS: Record<FormatKind, string> = { bold: "b", italic: "i", underline: "u" };
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/** Marked text to HTML for the page editor. Newlines stay as text; the editor shows them with pre-wrap. */
export function markedToHtml(source: string): string {
  // [center] and [page break] stay visible in the popup editor, so they can be seen and edited.
  const { plain, toggles, colors } = parseFormatting(source, false, true);
  const on: Style = { ...PLAIN };
  // Each open tag as [opening, closing]; all are closed and reopened at every change so they nest.
  const open = () => [
    ...KINDS.filter((k) => on[k]).map((k) => [`<${TAGS[k]}>`, `</${TAGS[k]}>`]),
    ...(on.color ? [[`<span style="color:${on.color}">`, "</span>"]] : []),
    ...(on.highlight ? [[`<span style="background-color:${on.highlight}">`, "</span>"]] : [])
  ];
  let html = "";
  for (let i = 0; i <= plain.length; i += 1) {
    const flips = toggles.get(i);
    const changes = colors.get(i);
    if (flips || changes) {
      html += open().reverse().map(([, close]) => close).join("");
      for (const k of flips ?? []) on[k] = !on[k];
      for (const c of changes ?? []) on[c.kind] = c.value;
      html += open().map(([opening]) => opening).join("");
    }
    if (i < plain.length) html += ESCAPES[plain[i]] ?? plain[i];
  }
  return html;
}
