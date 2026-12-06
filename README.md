# Typing Assistant

Made by Hector Gaffinel.

A browser extension that types your text for you at a human pace. It works in Google Docs, Word Online and any normal text box, with natural speed changes, small typos it fixes, and short breaks.

![Typing Assistant typing a note](docs/demo.gif)

Watch the 30 second ad (sound on): [typing-assistant-showcase.mp4](https://github.com/CosmeticAura/typing-assistant/raw/main/docs/typing-assistant-showcase.mp4)

## What it does

- The text box in the popup looks and works like a Google Docs page.
- Bold, italic and underline carry over. Paste from Docs, Word or a web page and the formatting stays. Cmd or Ctrl plus B, I or U also work.
- While typing, it presses the same shortcuts in Google Docs so the formatting shows up there too.
- Break length and break frequency follow the length of your text until you move those sliders yourself.
- Stop at any time and resume from the same spot later.
- Two modes. Bot types on its own. Override types the next character each time you press any key, and Backspace deletes. Each mode has its own keybind (Option+Shift+S and Option+Shift+O by default).
- Start from any word, Restart a run from scratch, and see a word count and rough finish time.
- While it types, your other keys, clicks and selections are blocked so nothing can mess up the text.

## Install

Get the latest version from the [Releases page](https://github.com/CosmeticAura/typing-assistant/releases/latest). It has install steps for Firefox, Zen and Chrome. You can also build it yourself (below).

Chrome, Edge, Brave or Arc:
1. Unzip `build/chrome-mv3-prod.zip`.
2. Open `chrome://extensions` and turn on Developer mode.
3. Click Load unpacked and pick the unzipped folder.

Firefox or Zen:
1. Open `about:debugging#/runtime/this-firefox`.
2. Click Load Temporary Add-on and pick `build/firefox-mv3-prod.zip` (or `manifest.json` inside the built folder).
3. Firefox removes temporary add-ons when it closes, so load it again after a restart.

## Use

1. Click into the place you want the text typed, for example a Google Doc.
2. Open Typing Assistant from the toolbar.
3. Paste your text, set the speed and breaks, and press Start.
4. Open the popup again to Stop, Resume, or Run Test to check the page accepts typing.

## Build it yourself

You need Node and pnpm.

```bash
pnpm install
pnpm build            # Chrome, into build/chrome-mv3-prod
pnpm build:firefox    # Firefox, into build/firefox-mv3-prod
pnpm package          # both zips
pnpm test             # unit tests
pnpm typecheck
```

## Change it yourself

Coding agents (Claude Code, Codex, Cursor and others) should start with [AGENTS.md](./AGENTS.md): it has the commands, a file map and the rules. Run `npx pnpm install`, then `npx pnpm check` after each change.

Anyone can copy and change Typing Assistant for noncommercial use. Fork the repo, make your changes, and open a pull request if you want them added here. If you share your own version, keep the `LICENSE` file and the notice lines below in it, and credit Typing Assistant by Hector Gaffinel.

## Credit and license

Typing Assistant is made and maintained by Hector Gaffinel: the Docs style editor, formatting support, Bot and Override modes, keybinds, realistic typos, Start from, Restart, the theme, name and logo.

It started from Dripwriter Origin by Alexey Fedorov, and it is shared under that project's [Dripwriter Origin License](./LICENSE): free for noncommercial use only. Commercial use needs a license from Alexey Fedorov.

Typing Assistant changes: Copyright (c) 2026 Hector Gaffinel

Required Notice: Copyright (c) 2026 Alexey Fedorov
