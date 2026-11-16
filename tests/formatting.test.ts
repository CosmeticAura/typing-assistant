import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFormatting } from "../src/lib/formatting.ts";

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
