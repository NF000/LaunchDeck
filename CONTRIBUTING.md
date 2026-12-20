# Contributing to LaunchDeck

Thanks for your interest in improving LaunchDeck! This document explains how to
set up the project and what to keep in mind when submitting changes.

## Development setup

Requirements: Node.js 18+ (22+ recommended) and npm.

```powershell
git clone https://github.com/NF000/LaunchDeck.git
cd LaunchDeck
npm install
npm start
```

`npm start` compiles the TypeScript sources and launches the Electron window.

## Project layout

- `src/main/` — Electron main process (IPC handlers, process management, config,
  environment detection, port allocation, log storage)
- `src/preload.ts` — `contextBridge` API exposed to the renderer
- `src/renderer.ts` — UI logic (compiled as a plain browser script, `module: none`)
- `src/shared/types.ts` — types shared between main and renderer
- `static/` — HTML, CSS, and the app icon
- `tests/` — unit tests for pure functions

Note: the renderer is compiled with `module: "none"` (see `tsconfig.renderer.json`).
It runs as a classic script in the browser, so it must not use `import`/`require`
of runtime values. Type-only imports are fine.

## Useful commands

```powershell
npm run build     # compile both main and renderer
npm run watch     # continuously compile the main process
npm test          # compile + run unit tests
npm start         # build + launch Electron
```

## Before submitting a pull request

- Run `npm test` and make sure all tests pass.
- Keep personal configuration out of the repo. `projects.json` and
  `window-state.json` are gitignored because they contain local paths. If you
  add a configuration field, update `projects.example.json` accordingly.
- If you add a new IPC channel, register it in both `src/preload.ts` and the
  main process handlers, and keep the channel names aligned.
- For behavior changes, add a short note to `CHANGELOG.md` under `Unreleased`.
- Do not commit build outputs (`dist/`, `release/`) or `node_modules/`.

## Reporting issues

Please include your OS version, Node/Electron version, and steps to reproduce.
If the issue involves a specific project configuration, paste a sanitized
version of the relevant `projects.json` entry (remove local paths).

## License

By contributing, you agree that your contributions will be licensed under the
MIT License.
