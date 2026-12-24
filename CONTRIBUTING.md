# Contributing to ClipDeck

Thanks for your interest in improving ClipDeck! Contributions of all sizes—bug reports, feature ideas, UI polish, and pull requests—are welcome.

## Guiding Principles

1. **Zero-touch source safety:** ClipDeck must never modify, rename, overwrite, or delete files inside a user's source clips folders.
2. **No bloat or accounts:** Keep ClipDeck 100% local, login-free, ad-free, and built with plain Electron + modular vanilla HTML/CSS/JS (no heavy frontend bundler frameworks).
3. **Security first:** Keep `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and strict path validation on all custom protocol and IPC handlers.

## Local Development

1. Install **Node.js** (v20+) and **FFmpeg** (`winget install Gyan.FFmpeg`).
2. Clone the repository and install dependencies:
   ```powershell
   npm install
   npm start
   ```
3. Before opening a PR, verify syntax and test a local build:
   ```powershell
   node --check main.js
   node --check preload.js
   node --check media.js
   node --check renderer/app.js
   npm run build
   ```

## Reporting Bugs

Please open a GitHub issue using the **Bug Report** template and include:
- Windows version and GPU (NVIDIA / AMD / Intel)
- Recording software & container format (e.g., OBS Hybrid MP4, ShadowPlay MP4, AMD ReLive, Xbox Game Bar)
- Steps to reproduce and any error message shown
