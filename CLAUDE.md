# Typing Assistant

A Plasmo browser extension (Chrome and Firefox MV3) that types text at a human pace.

## Source (`src/`)
- `src/PopupView.tsx`: popup UI, including the Docs style page editor
- `src/lib/formatting.ts`: **bold** / *italic* / __underline__ markers, paste parsing, editor HTML
- `src/content.ts`: content script, all typing simulation
- `src/lib/harness/`: per editor typing (Google Docs, Word Online, default)
- `src/background.ts`: service worker, frame targeting
- `src/types.ts`: shared types and `DEFAULT_SETTINGS`

Build: `pnpm build` | Firefox: `pnpm build:firefox` | Zips: `pnpm package` | Tests: `pnpm test` | Types: `pnpm typecheck`
