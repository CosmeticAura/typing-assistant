import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_HOTKEY, hasModifier, hotkeyFromEvent, hotkeyLabel, isHotkey, matchesHotkey } from "../src/lib/hotkey.ts";

const press = (code: string, mods: Partial<Record<"altKey" | "shiftKey" | "ctrlKey" | "metaKey", boolean>> = {}) => ({
  code,
  altKey: false,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods
});

test("matchesHotkey needs the exact key and modifiers", () => {
  assert.equal(matchesHotkey(press("KeyS", { altKey: true, shiftKey: true }), DEFAULT_HOTKEY), true);
  assert.equal(matchesHotkey(press("KeyS", { altKey: true }), DEFAULT_HOTKEY), false);
  assert.equal(matchesHotkey(press("KeyS", { altKey: true, shiftKey: true, metaKey: true }), DEFAULT_HOTKEY), false);
  assert.equal(matchesHotkey(press("KeyD", { altKey: true, shiftKey: true }), DEFAULT_HOTKEY), false);
});

test("hasModifier rejects plain and shift-only keys", () => {
  assert.equal(hasModifier(hotkeyFromEvent(press("KeyK"))), false);
  assert.equal(hasModifier(hotkeyFromEvent(press("KeyK", { shiftKey: true }))), false);
  assert.equal(hasModifier(hotkeyFromEvent(press("KeyK", { ctrlKey: true }))), true);
});

test("hotkeyLabel shows Mac symbols or named keys", () => {
  assert.equal(hotkeyLabel(DEFAULT_HOTKEY, true), "⌥⇧S");
  assert.equal(hotkeyLabel(DEFAULT_HOTKEY, false), "Alt+Shift+S");
  assert.equal(hotkeyLabel(hotkeyFromEvent(press("Digit5", { ctrlKey: true, metaKey: true })), true), "⌃⌘5");
});

test("isHotkey rejects junk from storage", () => {
  assert.equal(isHotkey(DEFAULT_HOTKEY), true);
  assert.equal(isHotkey(undefined), false);
  assert.equal(isHotkey({ code: "" }), false);
});
