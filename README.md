# Typing Assistant

A browser extension that types your text for you at a human pace. It works in Google Docs, Word Online and any normal text box, with natural speed changes, small typos it fixes, and short breaks.

![Typing Assistant logo](brand/logo.png)

## What it does

- The text box in the popup looks and works like a Google Docs page.
- Bold, italic and underline carry over. Paste from Docs, Word or a web page and the formatting stays. Cmd or Ctrl plus B, I or U also work.
- While typing, it presses the same shortcuts in Google Docs so the formatting shows up there too.
- Break length and break frequency follow the length of your text until you move those sliders yourself.
- Stop at any time and resume from the same spot later.
- Override keystrokes mode: turn it on under Mode and press Start, or press the Override keybind (Option+Shift+O by default) to switch it on and off. Then mash any keys: each one types the next character, Backspace deletes, and typos and false starts play out one key press at a time.
- While it types, your other keys, clicks and selections are blocked so nothing can mess up the text.

## Install

Download the zip for your browser from the `build` folder, or build it yourself (below).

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

## Credit and license

Typing Assistant is a changed version of Dripwriter Origin by Alexey Fedorov. The changes are the Docs style editor, formatting support, auto break settings, the Apple style theme, the new name and logo, and removing API mode.

It is shared under the original [Dripwriter Origin License](./LICENSE): free for noncommercial use only. Commercial use needs a license from the original author.

Required Notice: Copyright (c) 2026 Alexey Fedorov
