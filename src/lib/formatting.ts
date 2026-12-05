/**
 * Formatting lives in the popup text as plain markers: **bold**, *italic*,
 * __underline__. The typer strips them and presses the editor's shortcut
 * (Cmd/Ctrl+B, I, U) at the right spots instead.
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

export interface ParsedFormatting {
  /** The text that actually gets typed. */
  plain: string;
  /** toggles.get(i) are pressed before plain[i]; toggles.get(plain.length) after the last character. */
  toggles: Map<number, FormatKind[]>;
  /** blocks.get(i) run before plain[i] (and before its toggles). */
  blocks: Map<number, BlockKind[]>;
}

/** shiftPastSpace: move toggles before whitespace (needed by the Docs typer). The editor display turns it off. */
export function parseFormatting(source: string, shiftPastSpace = true, keepLineTags = false): ParsedFormatting {
  let plain = "";
  const on: Record<FormatKind, boolean> = { bold: false, italic: false, underline: false };
  const toggles = new Map<number, FormatKind[]>();
  const blocks = new Map<number, BlockKind[]>();
  const block = (kind: BlockKind) => blocks.set(plain.length, [...(blocks.get(plain.length) ?? []), kind]);
  let aligned = false;

  const toggle = (kind: FormatKind) => {
    on[kind] = !on[kind];
    // Docs pastes a lone space together with the next character, so a toggle must
    // never sit right after whitespace. Press it before the whitespace run instead.
    let at = plain.length;
    while (shiftPastSpace && at > 0 && /[ \t]/.test(plain[at - 1])) at -= 1;
    toggles.set(at, [...(toggles.get(at) ?? []), kind]);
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

  return { plain, toggles, blocks };
}

/** A single * is italic only when it hugs a word, so "5 * 3" and "* item" stay literal. */
function isItalicMarker(source: string, i: number, open: boolean) {
  if (open) return i > 0 && /\S/.test(source[i - 1]);
  return /\S/.test(source[i + 1] ?? "") && /\S\*/.test(source.slice(i + 1));
}

/**
 * Turns pasted HTML (Google Docs, Word, web pages, AI chats) into marked text.
 * Returns null when the paste has no bold, italic or underline, so the plain paste can go through.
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
  const state: Record<FormatKind, boolean> = { bold: false, italic: false, underline: false };

  const setState = (want: Record<FormatKind, boolean>) => {
    // Close in reverse so markers nest cleanly, then open what is newly on.
    for (const kind of [...KINDS].reverse()) {
      if (state[kind] && !want[kind]) {
        // Close before trailing whitespace: "*word *" would not read as italic and the * would be typed.
        const tail = /\s*$/.exec(out)![0];
        out = out.slice(0, out.length - tail.length) + MARKERS[kind] + tail;
        state[kind] = false;
      }
    }
    for (const kind of KINDS) {
      if (!state[kind] && want[kind]) {
        out += MARKERS[kind];
        state[kind] = true;
        found = true;
      }
    }
  };

  const emit = (text: string, want: Record<FormatKind, boolean>) => {
    // Leading whitespace goes before any new marker, so an opening marker always hugs a word.
    const lead = /^\s*/.exec(text)![0];
    if (!afterMarker) out += lead;
    text = text.slice(lead.length);
    if (!text) return;
    afterMarker = false;
    setState(want);
    out += text;
  };

  const closeAll = () => setState({ bold: false, italic: false, underline: false });

  const walk = (node: Node, inherited: Record<FormatKind, boolean>, listDepth: number, pre = false) => {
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

  root.childNodes.forEach((child) => walk(child, { bold: false, italic: false, underline: false }, 0));
  closeAll();

  return { text: out, found };
}

const TAGS: Record<FormatKind, string> = { bold: "b", italic: "i", underline: "u" };
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/** Marked text to HTML for the page editor. Newlines stay as text; the editor shows them with pre-wrap. */
export function markedToHtml(source: string): string {
  // [center] and [page break] stay visible in the popup editor, so they can be seen and edited.
  const { plain, toggles } = parseFormatting(source, false, true);
  const on: Record<FormatKind, boolean> = { bold: false, italic: false, underline: false };
  const open = () => KINDS.filter((k) => on[k]);
  let html = "";
  for (let i = 0; i <= plain.length; i += 1) {
    const flips = toggles.get(i);
    if (flips) {
      html += open().reverse().map((k) => `</${TAGS[k]}>`).join("");
      for (const k of flips) on[k] = !on[k];
      html += open().map((k) => `<${TAGS[k]}>`).join("");
    }
    if (i < plain.length) html += ESCAPES[plain[i]] ?? plain[i];
  }
  return html;
}
