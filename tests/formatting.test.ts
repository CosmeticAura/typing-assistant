import { test } from "node:test";
import assert from "node:assert/strict";
import { markedToHtml, nearestPreset, parseCssColor, parseFormatting, presetFor } from "../src/lib/formatting.ts";

const at = (src: string) => {
  const { plain, toggles } = parseFormatting(src);
  return { plain, toggles: Object.fromEntries(toggles) };
};

test("bold markers become toggles and are not typed", () => {
  assert.deepEqual(at("a **bold** b"), { plain: "a bold b", toggles: { 1: ["bold"], 6: ["bold"] } });
});

test("a toggle never lands right after whitespace", () => {
  // Docs pairs a lone space with the next char, so the toggle moves before the space.
  const { plain, toggles } = parseFormatting("x **y**");
  assert.equal(plain, "x y");
  assert.ok(!toggles.has(2));
});

test("italic needs to hug a word, so math stays literal", () => {
  assert.equal(at("5 * 3 = 15").plain, "5 * 3 = 15");
  assert.deepEqual(at("*hi*"), { plain: "hi", toggles: { 0: ["italic"], 2: ["italic"] } });
});

test("underline and an unclosed marker gets switched off at the end", () => {
  assert.deepEqual(at("__u__"), { plain: "u", toggles: { 0: ["underline"], 1: ["underline"] } });
  assert.deepEqual(at("**open"), { plain: "open", toggles: { 0: ["bold"], 4: ["bold"] } });
});

test("markers round trip into editor HTML", async () => {
  const { markedToHtml } = await import("../src/lib/formatting.ts");
  assert.equal(markedToHtml("a **b** <c>"), "a <b>b</b> &lt;c&gt;");
  assert.equal(markedToHtml("***x***"), "<b><i>x</i></b>");
});

test("[center] and [right] align one line, then the next line goes back to left", () => {
  const { plain, blocks } = parseFormatting("[center]Title\nBody\n[right]R");
  assert.equal(plain, "Title\nBody\nR");
  assert.deepEqual(Object.fromEntries(blocks), { 0: ["center"], 6: ["left"], 11: ["right"] });
});

test("[page break] on its own line becomes a page break and is not typed", () => {
  const { plain, blocks } = parseFormatting("A\n[page break]\nWorks Cited");
  assert.equal(plain, "A\nWorks Cited");
  assert.deepEqual(Object.fromEntries(blocks), { 2: ["pagebreak"] });
});

test("line tags in the middle of a line are typed as text", () => {
  assert.equal(parseFormatting("see [center] here").plain, "see [center] here");
});

test("color and highlight markers become color changes and are not typed", () => {
  const { plain, colors } = parseFormatting("a {color:#FF0000}red{/color} and {highlight:#ffff00}hi{/highlight}");
  assert.equal(plain, "a red and hi");
  assert.deepEqual(Object.fromEntries(colors), {
    1: [{ kind: "color", value: "#ff0000" }],
    5: [{ kind: "color", value: null }],
    9: [{ kind: "highlight", value: "#ffff00" }],
    12: [{ kind: "highlight", value: null }]
  });
});

test("an unclosed color is reset at the end, and a bad marker is typed as text", () => {
  const { plain, colors } = parseFormatting("{color:#00ff00}go {color:red}");
  assert.equal(plain, "go {color:red}");
  assert.deepEqual(colors.get(plain.length), [{ kind: "color", value: null }]);
});

test("pasted colors snap to the Docs palette, and default-looking ones are dropped", () => {
  assert.deepEqual(parseCssColor("rgb(255, 0, 0)"), [255, 0, 0]);
  assert.deepEqual(parseCssColor("#abc"), [0xaa, 0xbb, 0xcc]);
  assert.equal(parseCssColor("transparent"), null);
  assert.equal(parseCssColor("rgba(0, 0, 0, 0)"), null);
  assert.equal(nearestPreset([250, 5, 5]), "#ff0000");
  assert.equal(presetFor("color", "#000000"), null);
  assert.equal(presetFor("color", "rgb(51, 51, 51)"), null);
  assert.equal(presetFor("color", "#ffffff"), null);
  assert.equal(presetFor("color", "#1a73e8"), nearestPreset([0x1a, 0x73, 0xe8]));
  assert.equal(presetFor("highlight", "#ffffff"), null);
  assert.equal(presetFor("highlight", "#fff2cc"), "#fff2cc");
});

test("colors show in the editor as spans that nest with bold", () => {
  assert.equal(
    markedToHtml("**a{color:#ff0000}b**c{/color}"),
    '<b>a</b><b><span style="color:#ff0000">b</span></b><span style="color:#ff0000">c</span>'
  );
});
