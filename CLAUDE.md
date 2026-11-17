# Typing Assistant

A Plasmo browser extension (Chrome and Firefox MV3) that types text at a human pace.

## Source (`src/`)
- `src/popup/`: popup UI (`index.tsx`) and its styles (`popup.css`), including the Docs style page editor
- `brand/`: logo source (`logo.svg`) and render (`logo.png`). `assets/icon.png` is the toolbar icon
- `src/lib/formatting.ts`: **bold** / *italic* / __underline__ markers, paste parsing, editor HTML
- `src/content.ts`: content script, all typing simulation
- `src/lib/harness/`: per editor typing (Google Docs, Word Online, default)
- `src/background.ts`: service worker, frame targeting
- `src/types.ts`: shared types and `DEFAULT_SETTINGS`

Build: `pnpm build` | Firefox: `pnpm build:firefox` | Zips: `pnpm package` | Tests: `pnpm test` | Types: `pnpm typecheck`
