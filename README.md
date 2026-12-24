# ClipDeck

**A free, open-source, zero-login Windows desktop clip manager, non-destructive quick-cut editor, and live multi-track audio mixer.**

Built as a fast, ad-free, 100% local alternative to bloated cloud clip apps (Medal, SteelSeries GG Moments, Outplayed, etc.). Point ClipDeck at any folder of clips—whether recorded with **OBS**, **NVIDIA ShadowPlay / NVIDIA App**, **AMD ReLive**, **Xbox Game Bar**, or stored on a **NAS / SMB network share**—and browse, trim, mix audio tracks, and drag-and-drop finished clips straight into Discord.

---

## Highlights

- **100% Local & Private:** No accounts, no logins, no ads, no telemetry, no watermarks, no cloud uploads.
- **Zero-Touch Source Safety:** ClipDeck **never** modifies, renames, overwrites, or deletes your original recordings. All edits, titles, tags, thumbnails, waveforms, and lightweight audio proxies are stored locally in `%APPDATA%\ClipDeck`.
- **Works With Any Clip Setup:**
  - Supports `.mp4`, `.mkv`, `.mov`, `.webm`, `.flv`, and `.ts`.
  - Scan **multiple folders** at once (local drives, mapped drives like `Z:\`, or UNC paths like `\\server\Footage`) with automatic live folder watching.
  - Handles single-track clips and multi-track recordings (2, 4, 6, or 8+ audio streams) with built-in presets for **Standard**, **ShadowPlay 2-Track**, **OBS 4-Track**, and **OBS 6-Track (VOD / Full Mix on Track 1)**—including per-track default mute toggles so combined mix tracks never cause double audio.
- **Fast Gallery & On-Screen Audio Pre-Caching:**
  - Low-concurrency lazy thumbnail generation + search, folder pills, edited-status filter, sorting, and inline non-destructive renaming.
  - Background pre-caching quietly warms audio tracks & waveforms for visible on-screen clips (and adjacent clips while editing) so scrubbing and flipping through clips feels instant.
- **Non-Destructive Quick-Cut Editor & Event Markers:**
  - Always displays the full clip timeline with greyed-out trimmed ends you can pull back open anytime.
  - Optional non-destructive **Middle Cut (`X`)** to cut out dead air between highlights—restorable in one click.
  - **Timeline Icon Markers (`M`):** Pin **Kill**, **Clutch**, **Goal**, **Funny**, **Fail**, or custom **Note** icons above the timeline, snap In/Out `±5s` around any pin in one click, search clips by marker notes, and export them straight into DaVinci Resolve `.fcpxml` timelines.
  - Live waveform visualization that responds to your mixer levels.
- **Background System Tray & Active-Game Auto-Tagging:**
  - Optionally minimizes to the Windows System Tray on close and automatically pauses all background thumbnail/audio caching while minimized so gaming stays at near-0% overhead.
  - Automatically tags newly saved clips with your currently running foreground game (read-only Windows check—zero hooking, anti-cheat safe) plus multi-select bulk game tagging in the gallery.
- **100% Offline Local Transcripts (FFmpeg Whisper):**
  - Built-in **Transcript** tab powered by FFmpeg's local Whisper filter (no Python, no cloud, no API keys) with a one-click local voice model download (`~75 MB`).
  - Transcribes isolated Mic/Discord tracks cleanly into clickable timestamps, lets you pin spoken quotes directly onto the timeline, exports `.srt` subtitles, and makes spoken words searchable across your gallery.
- **Live Multi-Track Web Audio Mixer:**
  - Independent `0%`–`200%` gain sliders, **Mute (`M`)**, **Solo (`S`)**, editable track labels, live level meters, and tight A/V sync (`≤60ms` drift correction).
- **Hardware-Accelerated Exports + Native Drag-to-Discord:**
  - **Full Quality + Mixed Audio (Default):** Stream-copies video (`-c:v copy`, instant & lossless) + mixes your exact audio levels into AAC 256k.
  - **Share Export (Discord Ready):** Frame-accurate trim & middle-cut removal with automatic GPU detection (**NVIDIA NVENC**, **AMD AMF**, **Intel QuickSync**, with seamless **CPU `libx264`** fallback) and size presets (`High Quality`, `Discord ~10 MB`, `Discord ~25 MB`, `Target ~50 MB`).
  - **Lossless Trim (Raw Tracks):** Pure `-c copy` keeping selected unmuted tracks separate without re-encoding.
  - **DaVinci Resolve Handoff (`.fcpxml`):** Generates FCPXML v1.10 linked directly to your untouched master file with extendable handles.
  - **Native Drag-to-Discord:** Drag finished exports straight out of ClipDeck's bottom bar into Discord (or click **Copy File** and press `Ctrl+V`).

---

## Requirements

- **Windows 10 / 11 (64-bit)**
- **FFmpeg & FFprobe** available in your system `PATH`.
  - Quickest install via Windows Terminal / PowerShell:
    ```powershell
    winget install Gyan.FFmpeg
    ```
  - *(Restart ClipDeck after installing FFmpeg so Windows picks up the updated `PATH`.)*

---

## Install & Run

### Option 1: Download the Windows Installer (Recommended)
1. Go to the **[Releases](../../releases)** page and download the latest `ClipDeck-Setup-*.exe`.
2. Run the installer and launch **ClipDeck** (creates Desktop & Start Menu shortcuts you can pin to your taskbar).
3. On first launch, choose your clips folder(s) and optional audio track preset.

### Option 2: Run or Build From Source
Requires [Node.js](https://nodejs.org/) (v20+ recommended) and FFmpeg.

```powershell
git clone https://github.com/MrBalonie/clipdeck.git
cd clipdeck
npm install
npm start
```

To build the standalone Windows `.exe` installer:
```powershell
npm run build
```
The installer will be created in `dist/ClipDeck-Setup-<version>.exe`.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` | Play / Pause |
| `I` / `O` | Set In / Out trim handle at playhead |
| `X` | Insert non-destructive middle cut segment |
| `M` | Drop a timeline marker pin at playhead |
| `←` / `→` | Nudge playhead `0.05s` (hold `Shift` for `0.5s`) |
| `Alt + ←` / `Alt + →` | Previous / Next clip in current gallery view |
| `Ctrl + S` | Save edit immediately (edits also auto-save) |
| `Double-click slider` | Reset track volume to `100%` |
| `Esc` | Close active modal |

---

## Architecture

ClipDeck is intentionally lightweight—**plain Electron + modular vanilla HTML/CSS/JS** with zero React/Webpack build bloat:

- `main.js` — Electron main process, frameless window, custom `clipmedia://` HTTP Range (`206 Partial Content`) media protocol, multi-folder `chokidar` watchers, local `%APPDATA%\ClipDeck` cache & sidecar metadata, and native Windows drag-out.
- `preload.js` — Secure `contextBridge` IPC surface (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
- `media.js` — `ffprobe` metadata parser, hardware encoder prober (`h264_nvenc` / `h264_amf` / `h264_qsv` / `libx264`), lazy thumbnail queue, on-screen audio pre-cache queue, waveform generator, export pipelines, and FCPXML v1.10 generator.
- `renderer/` — Frameless dark UI (`index.html`, `styles.css`, `app.js`) with Web Audio API multi-track playback & sync engine.

---

## License

Released under the [MIT License](LICENSE). Free forever for everyone.
