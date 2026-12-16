# Typing Assistant: guide for coding agents

A Chrome and Firefox (Manifest V3) extension, built with Plasmo, React and TypeScript, that types the user's text into a page at a human pace. Made by CosmeticAura. Read this file before changing anything.

## Commands

No global pnpm is needed: `npx pnpm install` once, then:

| Goal | Command |
|---|---|
| Typecheck and unit tests (run before saying you are done) | `npx pnpm check` |
| Chrome build, load unpacked from `build/chrome-mv3-prod` | `npx pnpm build` |
| Firefox build | `npx pnpm build:firefox` |
| Build and zip both browsers into `build/` | `npx pnpm package` |
| Live reload while editing | `npx pnpm dev` |
| Integration tests against a real Google Doc (see `tests/integration/README.md`) | `npx pnpm test:integration` |

Unit tests are plain `node --test` on `.ts` files (Node 23+ strips the types). They cannot use the DOM, so DOM code is checked by building and trying it in a browser.

## Map

| File | What it does |
|---|---|
| `src/content.ts` | Content script in every frame. The typing loop (speed, typos, false starts, breaks), Stop, Resume, Restart, Start from, Override mode, keybinds, and blocking the user's keys and clicks while a run types. |
| `src/lib/harness/` | One "harness" per kind of editor, behind the `Harness` interface in `types.ts`: `docs.ts` (Google Docs), `word.ts` (Word Online), `default.ts` (any textarea, input or contenteditable). `registry.ts` picks one. |
| `src/lib/insertion.ts` | Shared "try each input method until one provably lands" logic. Pure, unit tested. |
| `src/background.ts` | Service worker. Remembers which frame of a tab the user clicked (in `chrome.storage.session`, because the worker is shut down when idle) and runs the keybinds with the popup closed. |
| `src/popup/index.tsx`, `popup.css` | The popup: Docs-like text editor, sliders, Bot/Override switch, Start from, buttons. Light theme only. |
| `src/lib/formatting.ts` | `**bold**`, `*italic*`, `__underline__`, `{color:#rrggbb}`/`{highlight:#rrggbb}` markers (snapped to the Docs palette): parsing, paste HTML to markers, markers to editor HTML. |
| `src/lib/resume.ts`, `typos.ts`, `hotkey.ts`, `frame-select.ts` | Small pure helpers, each with a test in `tests/`. |
| `src/types.ts` | Message types between popup, worker and content script, and `DEFAULT_SETTINGS`. |

## How it works (read before touching typing code)

- Every edit is verified. A harness applies an input method, then checks that the editor really changed; if not, it tries the next method. Never count a character as typed until it is verified, because Stop and Resume rely on that count.
- Google Docs draws text on a canvas, so the Docs harness verifies by watching its caret (`.kix-cursor`) move, not by reading text.
- Formatting is stored in the text as markers and pressed as Cmd/Ctrl+B, I, U while typing. Loop indexes count the plain text, with markers removed.
- Settings are saved in `chrome.storage.local` under `typingAssistantSettings`; the keybinds under `typingAssistantHotkey` and `typingAssistantOverrideHotkey`. Keep these keys, or users lose their settings.

## Rules

- Run `npx pnpm check` after every change. Add a test in `tests/` for new pure logic.
- Keep `LICENSE` and the `Required Notice:` line in `README.md` exactly as they are. The project started from Dripwriter Origin and its license requires them; it also allows noncommercial use only.
- Keep the "Made by CosmeticAura" credit.
- New version: change `version` in both `package.json` and `src/lib/version.ts`. Firefox's add-on store rejects a version number it has seen before.
- Don't add permissions to the manifest (the `manifest` block in `package.json`) without saying why; users see them on install.
- Commit the updated `build/*.zip` files only when you make a release.
