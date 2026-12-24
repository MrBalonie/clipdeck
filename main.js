const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  shell,
  clipboard,
  nativeImage,
  Tray,
  Menu,
} = require('electron');
const chokidar = require('chokidar');
const media = require('./media');

// Keep userData cleanly under %APPDATA%\ClipDeck on fast local NVMe
app.setName('ClipDeck');

// Register privileged custom media protocol BEFORE app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'clipmedia',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.webm', '.flv', '.ts']);
const IGNORED_DIR_NAMES = new Set([
  '_clipdeck_exports',
  'node_modules',
  '$recycle.bin',
  'system volume information',
  '.git',
  '.trash',
]);

// Neutral universal defaults for any recording setup (OBS, ShadowPlay, ReLive, Game Bar, etc.)
const DEFAULT_TRACK_NAMES = [
  'Track 1',
  'Track 2',
  'Track 3',
  'Track 4',
  'Track 5',
  'Track 6',
];

const DEFAULT_TRACK_MUTED = [false, false, false, false, false, false];

let mainWindow = null;
let tray = null;
let isQuitting = false;
let appConfig = null;
let capabilities = null;
let cacheDirs = null;
let editsDir = null;
let modelsDir = null;
let configPath = null;
let thumbQueue = null;
let precacheQueue = null;
let libraryWatchers = [];
let watcherDebounce = null;
let dragIconImage = null;

// In-memory index of scanned clips
const clipMap = new Map(); // clipId -> clip object
const exportedFilesSession = new Set();

function getDefaultExportFolder() {
  try {
    return path.join(app.getPath('videos'), 'ClipDeck Exports');
  } catch (_) {
    return path.join(app.getPath('home'), 'Videos', 'ClipDeck Exports');
  }
}

function normalizeFoldersList(folders, legacySingle = '') {
  const raw = [];
  if (Array.isArray(folders)) {
    raw.push(...folders);
  }
  if (raw.length === 0 && legacySingle) {
    raw.push(legacySingle);
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    const key = path.resolve(trimmed).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function getConfiguredFolders() {
  if (!appConfig) return [];
  return normalizeFoldersList(appConfig.clipsFolders, appConfig.clipsFolder);
}

function getDefaultConfig() {
  return {
    clipsFolder: '',
    clipsFolders: [],
    exportFolder: getDefaultExportFolder(),
    defaultTrackNames: [...DEFAULT_TRACK_NAMES],
    defaultTrackMuted: [...DEFAULT_TRACK_MUTED],
    precacheVisibleAudio: true,
    minimizeToTray: true,
    autoTagNewClips: true,
    whisperModelId: 'tiny.en',
    windowBounds: { width: 1440, height: 880 },
  };
}

async function initUserDataDirs() {
  const userData = app.getPath('userData');
  configPath = path.join(userData, 'config.json');
  editsDir = path.join(userData, 'edits');
  modelsDir = path.join(userData, 'models');
  const cacheRoot = path.join(userData, 'cache');
  cacheDirs = {
    root: cacheRoot,
    thumbnails: path.join(cacheRoot, 'thumbnails'),
    probes: path.join(cacheRoot, 'probes'),
    proxies: path.join(cacheRoot, 'proxies'),
    waveforms: path.join(cacheRoot, 'waveforms'),
    transcripts: path.join(cacheRoot, 'transcripts'),
  };

  await Promise.all([
    fsp.mkdir(editsDir, { recursive: true }),
    fsp.mkdir(modelsDir, { recursive: true }),
    fsp.mkdir(cacheDirs.thumbnails, { recursive: true }),
    fsp.mkdir(cacheDirs.probes, { recursive: true }),
    fsp.mkdir(cacheDirs.proxies, { recursive: true }),
    fsp.mkdir(cacheDirs.waveforms, { recursive: true }),
    fsp.mkdir(cacheDirs.transcripts, { recursive: true }),
  ]);

  thumbQueue = new media.ThumbnailQueue(cacheDirs, 2);
  precacheQueue = new media.AudioPrecacheQueue(cacheDirs, {
    onClipCached: (clipId, probeData) => {
      const clip = clipMap.get(clipId);
      if (clip) {
        clip.audioCached = true;
        if (probeData) {
          clip.duration = probeData.duration;
          clip.width = probeData.width;
          clip.height = probeData.height;
          clip.fps = probeData.fps;
          clip.audioTrackCount = probeData.audioTracks.length;
        }
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('library:audio-cached', {
          clipId,
          audioCached: true,
          duration: clip ? clip.duration : null,
          width: clip ? clip.width : null,
          height: clip ? clip.height : null,
          fps: clip ? clip.fps : null,
          audioTrackCount: clip ? clip.audioTrackCount : null,
        });
      }
    },
    onStatusChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('library:precache-status', status);
      }
    },
  });
}

async function loadConfig() {
  const defaults = getDefaultConfig();
  try {
    const raw = await fsp.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);

    let trackNames = [...DEFAULT_TRACK_NAMES];
    if (Array.isArray(parsed.defaultTrackNames) && parsed.defaultTrackNames.length > 0) {
      trackNames = DEFAULT_TRACK_NAMES.map(
        (fallback, i) => (parsed.defaultTrackNames[i] && String(parsed.defaultTrackNames[i]).trim()) || fallback
      );
    }

    const trackMuted = DEFAULT_TRACK_MUTED.map((fallback, i) =>
      Array.isArray(parsed.defaultTrackMuted) && typeof parsed.defaultTrackMuted[i] === 'boolean'
        ? parsed.defaultTrackMuted[i]
        : fallback
    );

    const clipsFolders = normalizeFoldersList(parsed.clipsFolders, parsed.clipsFolder);

    appConfig = {
      ...defaults,
      ...parsed,
      clipsFolders,
      clipsFolder: clipsFolders[0] || '',
      defaultTrackNames: trackNames,
      defaultTrackMuted: trackMuted,
    };
  } catch (_) {
    appConfig = defaults;
  }
  return appConfig;
}

async function saveConfig(partial) {
  const next = {
    ...appConfig,
    ...partial,
  };
  if ('clipsFolders' in partial) {
    next.clipsFolders = normalizeFoldersList(partial.clipsFolders);
    next.clipsFolder = next.clipsFolders[0] || '';
  } else if ('clipsFolder' in partial) {
    next.clipsFolders = normalizeFoldersList([], partial.clipsFolder);
    next.clipsFolder = next.clipsFolders[0] || '';
  }
  appConfig = next;
  await fsp.writeFile(configPath, JSON.stringify(appConfig, null, 2), 'utf8');
  return appConfig;
}

function isPathInside(targetPath, parentDir) {
  if (!targetPath || !parentDir) return false;
  const resolvedTarget = path.resolve(targetPath);
  const resolvedParent = path.resolve(parentDir);
  const rel = path.relative(resolvedParent, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.flv') return 'video/x-flv';
  if (ext === '.ts') return 'video/mp2t';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  return 'application/octet-stream';
}

function nodeStreamToWeb(nodeStream) {
  let closed = false;
  return new ReadableStream({
    start(controller) {
      nodeStream.on('data', (chunk) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch (_) {
          closed = true;
          nodeStream.destroy();
        }
      });
      nodeStream.on('end', () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch (_) {}
      });
      nodeStream.on('error', (err) => {
        if (closed) return;
        closed = true;
        try {
          controller.error(err);
        } catch (_) {}
      });
    },
    cancel() {
      closed = true;
      nodeStream.destroy();
    },
  });
}

function resolveAuthorizedMediaPath(requestUrl) {
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch (_) {
    return null;
  }

  const host = (parsed.hostname || '').toLowerCase();
  const segments = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));

  if (host === 'source' && segments.length === 1) {
    const clipId = segments[0];
    if (!/^[a-f0-9]{16}$/.test(clipId)) return null;
    const clip = clipMap.get(clipId);
    if (!clip) return null;
    const folders = getConfiguredFolders();
    if (folders.length === 0) return null;
    const allowed = folders.some((folder) => isPathInside(clip.filePath, folder));
    if (!allowed) return null;
    return clip.filePath;
  }

  if (host === 'thumb' && segments.length === 1) {
    const fileName = segments[0];
    if (!/^[a-f0-9]{16}\.jpg$/.test(fileName)) return null;
    const full = path.join(cacheDirs.thumbnails, fileName);
    if (!isPathInside(full, cacheDirs.thumbnails)) return null;
    return full;
  }

  if (host === 'proxy' && segments.length === 2) {
    const [mediaKey, fileName] = segments;
    if (!/^[a-f0-9]{16}$/.test(mediaKey)) return null;
    if (!/^track_\d+\.m4a$/.test(fileName)) return null;
    const full = path.join(cacheDirs.proxies, mediaKey, fileName);
    if (!isPathInside(full, cacheDirs.proxies)) return null;
    return full;
  }

  return null;
}

function registerClipMediaProtocol() {
  protocol.handle('clipmedia', async (request) => {
    const filePath = resolveAuthorizedMediaPath(request.url);
    if (!filePath) {
      return new Response('Forbidden', { status: 403 });
    }

    let stat;
    try {
      stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        return new Response('Not Found', { status: 404 });
      }
    } catch (_) {
      return new Response('Not Found', { status: 404 });
    }

    const fileSize = stat.size;
    const mimeType = getMimeType(filePath);
    const rangeHeader = request.headers.get('range');

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(fileSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        },
      });
    }

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!match) {
        return new Response('Invalid Range', {
          status: 416,
          headers: { 'Content-Range': `bytes */${fileSize}` },
        });
      }

      let start;
      let end;
      if (match[1] === '' && match[2] !== '') {
        const suffix = Number(match[2]);
        start = Math.max(0, fileSize - suffix);
        end = fileSize - 1;
      } else {
        start = Number(match[1]);
        end = match[2] !== '' ? Number(match[2]) : fileSize - 1;
      }

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        start >= fileSize ||
        end < start
      ) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${fileSize}` },
        });
      }

      end = Math.min(end, fileSize - 1);
      const chunkLength = end - start + 1;
      const fsStream = fs.createReadStream(filePath, {
        start,
        end,
        highWaterMark: 256 * 1024,
      });

      return new Response(nodeStreamToWeb(fsStream), {
        status: 206,
        headers: {
          'Content-Type': mimeType,
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Content-Length': String(chunkLength),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        },
      });
    }

    const fsStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    return new Response(nodeStreamToWeb(fsStream), {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(fileSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
      },
    });
  });
}

async function readEditSidecar(clipId) {
  const editPath = path.join(editsDir, `${clipId}.json`);
  try {
    const raw = await fsp.readFile(editPath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function writeEditSidecar(clipId, editState) {
  if (!/^[a-f0-9]{16}$/.test(clipId)) {
    throw new Error('Invalid clipId');
  }
  const editPath = path.join(editsDir, `${clipId}.json`);
  const payload = {
    ...editState,
    updatedAt: Date.now(),
  };
  await fsp.writeFile(editPath, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function readCachedProbeSync(mediaKey) {
  const probePath = path.join(cacheDirs.probes, `${mediaKey}.json`);
  try {
    if (fs.existsSync(probePath)) {
      return JSON.parse(fs.readFileSync(probePath, 'utf8'));
    }
  } catch (_) {}
  return null;
}

function readCachedTranscriptSync(mediaKey) {
  if (!cacheDirs || !cacheDirs.transcripts) return null;
  const p = path.join(cacheDirs.transcripts, `${mediaKey}.json`);
  try {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch (_) {}
  return null;
}

const GENERIC_CLIP_PREFIXES = new Set([
  'screen',
  'desktop',
  'replay',
  'recording',
  'video',
  'clip',
  'capture',
  'medal',
  'obs',
  'shadowplay',
  'nvidia',
  'amd',
  'relive',
  'gamebar',
  'root',
  'clips',
  'footage',
  'videos',
]);

function cleanGameLabel(raw) {
  if (!raw) return '';
  let s = String(raw)
    .replace(/[™®©]/g, '')
    .replace(/\.exe$/i, '')
    .replace(/\s*[-–|]\s*(DirectX\s*\d+|DX\d+|Vulkan|OpenGL|64-bit|32-bit).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length < 2 || s.length > 48) return '';
  if (/^\d{4}[-_]\d{2}[-_]\d{2}/.test(s) || /^\d+$/.test(s)) return '';
  if (GENERIC_CLIP_PREFIXES.has(s.toLowerCase())) return '';
  return s;
}

function inferGameFromClip(fileInfo, edit) {
  // 1. Explicit manual or auto-detected game tag always wins
  if (edit && typeof edit.game === 'string' && edit.game.trim()) {
    return edit.game.trim();
  }
  // 2. Real subfolder name (when clip sits inside a game subfolder, not Root)
  if (
    fileInfo.subfolder &&
    fileInfo.subfolder !== 'Root' &&
    fileInfo.subfolder !== fileInfo.sourceRoot
  ) {
    const cleanedSub = cleanGameLabel(fileInfo.subfolder);
    if (cleanedSub) return cleanedSub;
  }
  // 3. Clean filename prefix like "MyGame_179c883b-..." or "MyGame 2026-12-20..."
  const base = fileInfo.baseName || '';
  const match =
    /^([A-Za-z][A-Za-z0-9 '&.:-]{1,34}?)[_\s-](?:[0-9a-f]{8}-[0-9a-f]{4}-|\d{4}[-_.]\d{2}[-_.]\d{2}|replay|clip)/i.exec(
      base
    );
  if (match && match[1]) {
    const candidate = cleanGameLabel(match[1].replace(/_/g, ' '));
    if (candidate && !/^screen\s*\d*$/i.test(candidate)) {
      return candidate;
    }
  }
  return '';
}

const NON_GAME_PROCESSES = new Set([
  'explorer',
  'clipdeck',
  'electron',
  'obs64',
  'obs32',
  'discord',
  'discordptb',
  'discordcanary',
  'chrome',
  'msedge',
  'firefox',
  'brave',
  'opera',
  'gx',
  'code',
  'powershell',
  'pwsh',
  'cmd',
  'windowsterminal',
  'taskmgr',
  'applicationframehost',
  'shellexperiencehost',
  'searchhost',
  'startmenuexperiencehost',
  'lockapp',
  'nvidia share',
  'nvcontainer',
  'steam',
  'steamwebhelper',
  'epicgameslauncher',
  'battle.net',
  'spotify',
  'notepad',
]);

// Read-only Windows foreground window check (zero hooking, anti-cheat safe!)
function detectActiveGameName() {
  return new Promise((resolve) => {
    const psScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ClipDeckWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@
try {
  $hwnd = [ClipDeckWin32]::GetForegroundWindow()
  $pidOut = [uint32]0
  [void][ClipDeckWin32]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
  if ($pidOut -gt 0) {
    $p = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
    if ($p) {
      $prod = ''
      $desc = ''
      try {
        $vi = $p.MainModule.FileVersionInfo
        if ($vi) { $prod = $vi.ProductName; $desc = $vi.FileDescription }
      } catch {}
      @{ name = $p.ProcessName; title = $p.MainWindowTitle; prod = $prod; desc = $desc } | ConvertTo-Json -Compress
    }
  }
} catch {}
`;
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { windowsHide: true }
    );
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString()));
    child.on('error', () => resolve(''));
    child.on('close', () => {
      try {
        const info = JSON.parse(out.trim());
        const procName = String(info.name || '').toLowerCase();
        if (!procName || NON_GAME_PROCESSES.has(procName)) {
          resolve('');
          return;
        }
        const best =
          cleanGameLabel(info.prod) ||
          cleanGameLabel(info.desc) ||
          cleanGameLabel(info.title) ||
          cleanGameLabel(info.name);
        resolve(best || '');
      } catch (_) {
        resolve('');
      }
    });
  });
}

function hasEditChanges(edit, probe) {
  if (!edit) return false;
  if (edit.title && edit.title.trim()) return true;
  if (edit.game && edit.game.trim()) return true;
  if (Array.isArray(edit.tags) && edit.tags.length > 0) return true;
  if (Array.isArray(edit.markers) && edit.markers.length > 0) return true;
  if (Array.isArray(edit.cutSegments) && edit.cutSegments.some((c) => c && c.enabled !== false)) {
    return true;
  }
  const dur = (probe && probe.duration) || 0;
  if (typeof edit.trimStart === 'number' && edit.trimStart > 0.08) return true;
  if (typeof edit.trimEnd === 'number' && dur > 0 && edit.trimEnd < dur - 0.08) return true;
  if (edit.mixer) {
    for (const k of Object.keys(edit.mixer)) {
      const m = edit.mixer[k];
      if (!m) continue;
      if (m.muted || m.solo || (typeof m.volume === 'number' && Math.abs(m.volume - 1) > 0.02)) {
        return true;
      }
    }
  }
  return false;
}

function getFolderLabel(folderPath) {
  const trimmed = String(folderPath || '').replace(/[\\/]+$/, '');
  const base = path.basename(trimmed);
  return base || trimmed || 'Root';
}

async function walkClipsFolder(rootDir, useRootNameWhenTopLevel = false) {
  const found = [];
  const rootLabel = getFolderLabel(rootDir);

  async function walk(currentDir, depth = 0) {
    if (depth > 8) return;
    let entries;
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch (_) {
      return;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (!name || name.startsWith('.') || name.startsWith('$')) continue;
      const lower = name.toLowerCase();
      if (entry.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(lower)) continue;
        await walk(path.join(currentDir, name), depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(lower);
        if (!VIDEO_EXTENSIONS.has(ext)) continue;
        const fullPath = path.join(currentDir, name);
        try {
          const stat = await fsp.stat(fullPath);
          if (stat.size < 1024) continue; // skip empty/in-progress stubs
          const relDir = path.relative(rootDir, currentDir);
          const subfolder = relDir
            ? relDir.split(path.sep)[0]
            : useRootNameWhenTopLevel
            ? rootLabel
            : 'Root';
          found.push({
            filePath: fullPath,
            fileName: name,
            baseName: path.parse(name).name,
            subfolder,
            sourceRoot: rootLabel,
            relativePath: path.relative(rootDir, fullPath),
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            birthtimeMs: stat.birthtimeMs || stat.mtimeMs,
          });
        } catch (_) {}
      }
    }
  }

  await walk(rootDir, 0);
  return found;
}

async function scanLibrary() {
  thumbQueue.clear();
  if (precacheQueue) precacheQueue.clear();
  clipMap.clear();

  const folders = getConfiguredFolders();
  if (folders.length === 0) {
    return { clips: [], subfolders: [], folderMissing: false, missingFolders: [] };
  }

  const missingFolders = [];
  const rawFiles = [];
  const multiRoot = folders.length > 1;

  for (const folder of folders) {
    if (!fs.existsSync(folder)) {
      missingFolders.push(folder);
      continue;
    }
    const items = await walkClipsFolder(folder, multiRoot);
    rawFiles.push(...items);
  }

  if (missingFolders.length === folders.length) {
    return { clips: [], subfolders: [], folderMissing: true, missingFolders };
  }

  const clips = [];
  const subfolderSet = new Set();
  const gameSet = new Set();

  for (const f of rawFiles) {
    const clipId = media.computeClipId(f.filePath);
    if (clipMap.has(clipId)) continue; // deduplicate overlapping scan folders
    const mediaKey = media.computeMediaKey(f.filePath, f.size, f.mtimeMs);
    const probe = readCachedProbeSync(mediaKey);
    const edit = await readEditSidecar(clipId);
    const transcript = readCachedTranscriptSync(mediaKey);
    const hasThumb = thumbQueue.hasCachedThumbnail(mediaKey);
    const audioCached = probe ? media.hasCachedProxies(mediaKey, probe, cacheDirs) : false;
    const game = inferGameFromClip(f, edit);
    subfolderSet.add(f.subfolder);
    if (game) gameSet.add(game);

    const clipObj = {
      clipId,
      mediaKey,
      filePath: f.filePath,
      fileName: f.fileName,
      baseName: f.baseName,
      subfolder: f.subfolder,
      game,
      sourceRoot: f.sourceRoot,
      relativePath: f.relativePath,
      size: f.size,
      mtimeMs: f.mtimeMs,
      title: (edit && edit.title) || f.baseName,
      tags: (edit && Array.isArray(edit.tags) ? edit.tags : []),
      markers: (edit && Array.isArray(edit.markers) ? edit.markers : []),
      transcriptText: (transcript && transcript.fullText) || '',
      hasTranscript: Boolean(transcript && Array.isArray(transcript.segments) && transcript.segments.length > 0),
      edited: hasEditChanges(edit, probe),
      duration: probe ? probe.duration : null,
      width: probe ? probe.width : null,
      height: probe ? probe.height : null,
      fps: probe ? probe.fps : null,
      audioTrackCount: probe && Array.isArray(probe.audioTracks) ? probe.audioTracks.length : null,
      audioCached,
      thumbUrl: hasThumb ? `clipmedia://thumb/${mediaKey}.jpg` : null,
      sourceUrl: `clipmedia://source/${clipId}`,
    };

    clipMap.set(clipId, clipObj);
    clips.push(clipObj);
  }

  clips.sort((a, b) => b.mtimeMs - a.mtimeMs);

  return {
    clips,
    subfolders: Array.from(subfolderSet).sort((a, b) => a.localeCompare(b)),
    games: Array.from(gameSet).sort((a, b) => a.localeCompare(b)),
    folderMissing: false,
    missingFolders,
  };
}

async function closeAllLibraryWatchers() {
  const existing = libraryWatchers;
  libraryWatchers = [];
  await Promise.all(existing.map((w) => w.close().catch(() => {})));
}

async function restartLibraryWatcher() {
  await closeAllLibraryWatchers();

  const folders = getConfiguredFolders().filter((f) => fs.existsSync(f));
  if (folders.length === 0) {
    return;
  }

  const scheduleUpdate = () => {
    if (watcherDebounce) clearTimeout(watcherDebounce);
    watcherDebounce = setTimeout(async () => {
      try {
        const res = await scanLibrary();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('library:updated', res);
        }
      } catch (_) {}
    }, 900);
  };

  const handleFileEvent = async (filePath, eventType) => {
    const ext = path.extname(filePath || '').toLowerCase();
    if (!VIDEO_EXTENSIONS.has(ext)) return;

    // Background anti-cheat-safe auto game tagging when a brand-new clip lands
    if (eventType === 'add' && (!appConfig || appConfig.autoTagNewClips !== false)) {
      try {
        const clipId = media.computeClipId(filePath);
        const existingEdit = await readEditSidecar(clipId);
        if (!existingEdit || !existingEdit.game) {
          const activeGame = await detectActiveGameName();
          if (activeGame) {
            await writeEditSidecar(clipId, { ...(existingEdit || {}), game: activeGame });
          }
        }
      } catch (_) {}
    }

    scheduleUpdate();
  };

  for (const folder of folders) {
    const isNetworkLike =
      folder.startsWith('\\\\') || /^[D-Z]:\\/i.test(folder);
    try {
      const watcher = chokidar.watch(folder, {
        ignoreInitial: true,
        depth: 8,
        usePolling: false,
        awaitWriteFinish: {
          stabilityThreshold: isNetworkLike ? 2500 : 1200,
          pollInterval: 450,
        },
        ignored: (watchedPath) => {
          const parts = watchedPath.split(path.sep);
          for (const p of parts) {
            if (!p) continue;
            if (p.startsWith('.') || p.startsWith('$')) return true;
            if (IGNORED_DIR_NAMES.has(p.toLowerCase())) return true;
          }
          return false;
        },
      });

      watcher.on('add', (p) => handleFileEvent(p, 'add'));
      watcher.on('unlink', (p) => handleFileEvent(p, 'unlink'));
      watcher.on('error', () => {
        // Silently absorb transient SMB reconnect errors
      });
      libraryWatchers.push(watcher);
    } catch (_) {}
  }
}

async function getDirectorySize(dirPath) {
  let total = 0;
  async function walk(cur) {
    let entries;
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) {
        await walk(p);
      } else if (e.isFile()) {
        try {
          const st = await fsp.stat(p);
          total += st.size;
        } catch (_) {}
      }
    }
  }
  await walk(dirPath);
  return total;
}

async function clearLocalCache() {
  thumbQueue.clear();
  if (precacheQueue) precacheQueue.clear();
  const subdirs = [
    cacheDirs.thumbnails,
    cacheDirs.probes,
    cacheDirs.proxies,
    cacheDirs.waveforms,
    cacheDirs.transcripts,
  ];
  for (const dir of subdirs) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(dir, { recursive: true }).catch(() => {});
  }
  return { bytes: 0 };
}

function setLowPowerBackgroundMode(enabled) {
  if (enabled) {
    if (thumbQueue) thumbQueue.pause();
    if (precacheQueue) precacheQueue.pause();
  } else {
    if (thumbQueue) thumbQueue.resume();
    if (precacheQueue) precacheQueue.resume();
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  setLowPowerBackgroundMode(false);
}

function rebuildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open ClipDeck',
      click: () => showMainWindow(),
    },
    { type: 'separator' },
    {
      label: 'Auto-Tag New Clips by Active Game',
      type: 'checkbox',
      checked: !appConfig || appConfig.autoTagNewClips !== false,
      click: (item) => {
        saveConfig({ autoTagNewClips: item.checked }).catch(() => {});
      },
    },
    {
      label: 'Minimize to Tray on Close',
      type: 'checkbox',
      checked: !appConfig || appConfig.minimizeToTray !== false,
      click: (item) => {
        saveConfig({ minimizeToTray: item.checked }).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: 'Quit ClipDeck',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupSystemTray() {
  if (tray) return;
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  const trayImg = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();
  tray = new Tray(trayImg);
  tray.setToolTip('ClipDeck — Idle in background (auto-tagging new clips)');
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  rebuildTrayMenu();
}

function createWindow() {
  const bounds = (appConfig && appConfig.windowBounds) || { width: 1440, height: 880 };
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  const dragIconPath = path.join(__dirname, 'assets', 'drag-icon.png');
  if (fs.existsSync(dragIconPath)) {
    dragIconImage = nativeImage.createFromPath(dragIconPath);
  }

  mainWindow = new BrowserWindow({
    width: Math.max(1080, bounds.width || 1440),
    height: Math.max(680, bounds.height || 880),
    minWidth: 1040,
    minHeight: 660,
    frame: false,
    show: false,
    backgroundColor: '#0c0e14',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('minimize', () => {
    // Pause background thumbnail & audio caching so gaming stays at 0% overhead
    setLowPowerBackgroundMode(true);
  });

  mainWindow.on('restore', () => {
    setLowPowerBackgroundMode(false);
  });

  mainWindow.on('show', () => {
    setLowPowerBackgroundMode(false);
  });

  mainWindow.on('maximize', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized-changed', true);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized-changed', false);
    }
  });

  mainWindow.on('close', (e) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMaximized()) {
      const b = mainWindow.getBounds();
      saveConfig({ windowBounds: { width: b.width, height: b.height } }).catch(() => {});
    }
    if (!isQuitting && appConfig && appConfig.minimizeToTray !== false) {
      e.preventDefault();
      mainWindow.hide();
      setLowPowerBackgroundMode(true);
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function registerIpcHandlers() {
  // Window controls
  ipcMain.handle('window:minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });
  ipcMain.handle('window:maximize-toggle', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => {
    if (mainWindow) mainWindow.close();
  });
  ipcMain.handle('window:is-maximized', () => {
    return mainWindow ? mainWindow.isMaximized() : false;
  });

  // Config & system
  ipcMain.handle('config:get', async () => appConfig);
  ipcMain.handle('config:save', async (_e, partial) => {
    const prevKey = JSON.stringify(getConfiguredFolders());
    const updated = await saveConfig(partial);
    const nextKey = JSON.stringify(getConfiguredFolders());
    if (updated.precacheVisibleAudio === false && precacheQueue) {
      precacheQueue.clear();
    }
    rebuildTrayMenu();
    if (nextKey !== prevKey) {
      await restartLibraryWatcher();
    }
    return updated;
  });
  ipcMain.handle('system:capabilities', async () => capabilities);
  ipcMain.handle('system:recheck-capabilities', async () => {
    capabilities = await media.checkCapabilities();
    return capabilities;
  });
  ipcMain.handle('system:copy-text', async (_e, { text }) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('system:version', async () => app.getVersion());
  ipcMain.handle('cache:info', async () => {
    const bytes = await getDirectorySize(cacheDirs.root);
    return { bytes, path: cacheDirs.root };
  });
  ipcMain.handle('cache:clear', async () => clearLocalCache());

  ipcMain.handle('dialog:pick-folder', async (_e, { title, defaultPath }) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: title || 'Select Folder',
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  // Library
  ipcMain.handle('library:scan', async () => scanLibrary());

  ipcMain.handle('library:request-thumb', async (_e, { clipId, highPriority }) => {
    const clip = clipMap.get(clipId);
    if (!clip) return null;

    if (thumbQueue.hasCachedThumbnail(clip.mediaKey) && clip.duration !== null) {
      return {
        clipId,
        thumbUrl: `clipmedia://thumb/${clip.mediaKey}.jpg`,
        duration: clip.duration,
        width: clip.width,
        height: clip.height,
        audioTrackCount: clip.audioTrackCount,
      };
    }

    thumbQueue.enqueue(
      {
        clipId,
        mediaKey: clip.mediaKey,
        filePath: clip.filePath,
        duration: clip.duration,
        needProbe: clip.duration === null,
        onReady: (thumbPath, probeData) => {
          if (probeData) {
            clip.duration = probeData.duration;
            clip.width = probeData.width;
            clip.height = probeData.height;
            clip.fps = probeData.fps;
            clip.audioTrackCount = probeData.audioTracks.length;
          }
          if (thumbPath) {
            clip.thumbUrl = `clipmedia://thumb/${clip.mediaKey}.jpg`;
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('library:thumb-ready', {
              clipId,
              thumbUrl: clip.thumbUrl,
              duration: clip.duration,
              width: clip.width,
              height: clip.height,
              fps: clip.fps,
              audioTrackCount: clip.audioTrackCount,
            });
          }
        },
      },
      Boolean(highPriority)
    );
    return { queued: true };
  });

  ipcMain.handle('library:precache-visible', async (_e, { clipIds }) => {
    if (!precacheQueue) return { queued: 0 };
    if (appConfig && appConfig.precacheVisibleAudio === false) {
      precacheQueue.clear();
      return { queued: 0 };
    }
    const ids = Array.isArray(clipIds) ? clipIds.slice(0, 14) : [];
    const jobs = [];
    for (const id of ids) {
      const clip = clipMap.get(id);
      if (!clip || clip.audioCached) continue;
      jobs.push({
        clipId: clip.clipId,
        mediaKey: clip.mediaKey,
        filePath: clip.filePath,
      });
    }
    precacheQueue.setTargets(jobs);
    return { queued: jobs.length };
  });

  // Clip open, probe, lazy proxy extraction & edit persistence
  ipcMain.handle('clip:open', async (_e, { clipId }) => {
    const clip = clipMap.get(clipId);
    if (!clip) throw new Error('Clip not found in library');

    // Prioritize the actively opened clip over background pre-caching
    if (precacheQueue) precacheQueue.pause();

    const probe = await media.probeClip(clip.filePath, clip.mediaKey, cacheDirs);
    clip.duration = probe.duration;
    clip.width = probe.width;
    clip.height = probe.height;
    clip.fps = probe.fps;
    clip.audioTrackCount = probe.audioTracks.length;

    const edit = await readEditSidecar(clipId);
    const transcript = readCachedTranscriptSync(clip.mediaKey);
    const alreadyCached = media.hasCachedProxies(clip.mediaKey, probe, cacheDirs);

    // Trigger proxy extraction asynchronously so video player starts immediately
    media
      .extractAudioProxies(
        clip.filePath,
        clip.mediaKey,
        probe,
        cacheDirs,
        (percent, stage) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('clip:proxy-progress', {
              clipId,
              mediaKey: clip.mediaKey,
              status: 'loading',
              percent,
              stage,
            });
          }
        }
      )
      .then(({ tracks, waveforms }) => {
        clip.audioCached = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('library:audio-cached', {
            clipId,
            audioCached: true,
            duration: clip.duration,
            width: clip.width,
            height: clip.height,
            fps: clip.fps,
            audioTrackCount: clip.audioTrackCount,
          });
          mainWindow.webContents.send('clip:proxy-progress', {
            clipId,
            mediaKey: clip.mediaKey,
            status: 'ready',
            percent: 100,
            tracks: tracks.map((t) => ({
              ...t,
              proxyUrl: `clipmedia://proxy/${clip.mediaKey}/track_${t.audioIndex}.m4a`,
            })),
            waveforms,
          });
        }
      })
      .catch((err) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('clip:proxy-progress', {
            clipId,
            mediaKey: clip.mediaKey,
            status: 'error',
            error: err.message,
          });
        }
      })
      .finally(() => {
        if (precacheQueue) precacheQueue.resume();
      });

    return {
      clip,
      probe,
      edit,
      transcript,
      alreadyCached,
      defaultTrackNames: appConfig.defaultTrackNames || DEFAULT_TRACK_NAMES,
      defaultTrackMuted: appConfig.defaultTrackMuted || DEFAULT_TRACK_MUTED,
    };
  });

  ipcMain.handle('clip:save-edit', async (_e, { clipId, editState }) => {
    const clip = clipMap.get(clipId);
    if (!clip) throw new Error('Clip not found');
    const saved = await writeEditSidecar(clipId, editState);
    clip.title = saved.title || clip.baseName;
    clip.game = (saved.game && saved.game.trim()) || clip.game || '';
    clip.tags = Array.isArray(saved.tags) ? saved.tags : [];
    clip.markers = Array.isArray(saved.markers) ? saved.markers : [];
    const probe = readCachedProbeSync(clip.mediaKey);
    clip.edited = hasEditChanges(saved, probe);
    return { saved, edited: clip.edited };
  });

  ipcMain.handle('clip:set-game-bulk', async (_e, { clipIds, game }) => {
    const clean = String(game || '').trim();
    const updated = [];
    for (const clipId of Array.isArray(clipIds) ? clipIds : []) {
      const clip = clipMap.get(clipId);
      if (!clip) continue;
      const existing = (await readEditSidecar(clipId)) || {};
      const saved = await writeEditSidecar(clipId, { ...existing, game: clean });
      clip.game = clean;
      const probe = readCachedProbeSync(clip.mediaKey);
      clip.edited = hasEditChanges(saved, probe);
      updated.push({ clipId, game: clip.game, edited: clip.edited });
    }
    return updated;
  });

  // Local offline Whisper transcription handlers
  ipcMain.handle('transcript:list-models', async () => {
    return {
      whisperSupported: Boolean(capabilities && capabilities.whisperFilter),
      models: media.listWhisperModels(modelsDir),
      selectedModelId: (appConfig && appConfig.whisperModelId) || 'tiny.en',
    };
  });

  ipcMain.handle('transcript:download-model', async (_e, { modelId }) => {
    const res = await media.downloadWhisperModel(modelId, modelsDir, (prog) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('transcript:model-progress', { modelId, ...prog });
      }
    });
    await saveConfig({ whisperModelId: modelId });
    return res;
  });

  ipcMain.handle('transcript:run', async (_e, { clipId, editState, trackMode, modelId }) => {
    const clip = clipMap.get(clipId);
    if (!clip) throw new Error('Clip not found');
    const probe = await media.probeClip(clip.filePath, clip.mediaKey, cacheDirs);
    const chosenId = modelId || (appConfig && appConfig.whisperModelId) || 'tiny.en';

    const payload = await media.transcribeClip(
      {
        filePath: clip.filePath,
        mediaKey: clip.mediaKey,
        probe,
        editState,
        trackMode,
        modelId: chosenId,
        modelsDir,
        cacheDirs,
      },
      (percent, stage) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('transcript:progress', { clipId, percent, stage });
        }
      }
    );

    clip.transcriptText = payload.fullText || '';
    clip.hasTranscript = payload.segments.length > 0;
    return payload;
  });

  ipcMain.handle('transcript:export-srt', async (_e, { clipId, segments, title }) => {
    const clip = clipMap.get(clipId);
    const outputDir = (appConfig && appConfig.exportFolder) || getDefaultExportFolder();
    const baseName = title || (clip && clip.title) || 'clip';
    const outPath = await media.exportTranscriptSrt({ segments, outputDir, baseName });
    return { outputPath: outPath };
  });

  ipcMain.handle('clip:rename', async (_e, { clipId, title }) => {
    const clip = clipMap.get(clipId);
    if (!clip) throw new Error('Clip not found');
    const existing = (await readEditSidecar(clipId)) || {};
    const nextTitle = String(title || '').trim() || clip.baseName;
    const saved = await writeEditSidecar(clipId, { ...existing, title: nextTitle });
    clip.title = nextTitle;
    const probe = readCachedProbeSync(clip.mediaKey);
    clip.edited = hasEditChanges(saved, probe);
    return { title: clip.title, edited: clip.edited };
  });

  // Shell helpers (read-only reveal/open)
  ipcMain.handle('shell:reveal-file', async (_e, { filePath }) => {
    if (!filePath || !fs.existsSync(filePath)) return false;
    shell.showItemInFolder(path.resolve(filePath));
    return true;
  });

  ipcMain.handle('shell:open-folder', async (_e, { folderPath }) => {
    const target = folderPath || appConfig.exportFolder;
    if (!target) return false;
    await fsp.mkdir(target, { recursive: true }).catch(() => {});
    await shell.openPath(path.resolve(target));
    return true;
  });

  // Export engine
  ipcMain.handle('export:start', async (_e, payload) => {
    const { clipId, editState, mode, preset, customFilename } = payload;
    const clip = clipMap.get(clipId);
    if (!clip) throw new Error('Clip not found');

    const probe = await media.probeClip(clip.filePath, clip.mediaKey, cacheDirs);
    const outputDir = appConfig.exportFolder || getDefaultExportFolder();
    const jobId = crypto.randomBytes(6).toString('hex');

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('export:progress', {
        jobId,
        clipId,
        mode,
        percent: 0,
        status: 'running',
      });
    }

    try {
      const result = await media.exportClip(
        jobId,
        {
          clip,
          probe,
          editState,
          mode,
          preset,
          outputDir,
          customFilename,
          capabilities,
        },
        (percent) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('export:progress', {
              jobId,
              clipId,
              mode,
              percent,
              status: 'running',
            });
          }
        }
      );

      exportedFilesSession.add(path.resolve(result.outputPath));

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('export:progress', {
          jobId,
          clipId,
          mode,
          percent: 100,
          status: 'done',
          result,
        });
      }
      return { jobId, ...result };
    } catch (err) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('export:progress', {
          jobId,
          clipId,
          mode,
          status: 'error',
          error: err.message,
        });
      }
      throw err;
    }
  });

  ipcMain.handle('export:cancel', async (_e, { jobId }) => {
    return media.cancelExport(jobId);
  });

  // Native Windows drag-and-drop out of ClipDeck straight into Discord!
  ipcMain.on('export:start-drag', (event, { filePath }) => {
    if (!filePath) return;
    const resolved = path.resolve(filePath);
    const allowed =
      exportedFilesSession.has(resolved) ||
      isPathInside(resolved, appConfig.exportFolder);
    if (!allowed || !fs.existsSync(resolved)) return;

    const icon =
      dragIconImage && !dragIconImage.isEmpty()
        ? dragIconImage
        : nativeImage.createEmpty();

    event.sender.startDrag({
      file: resolved,
      icon,
    });
  });

  // Copy real file to Windows clipboard (CF_HDROP) so Ctrl+V works directly in Discord!
  ipcMain.handle('export:copy-file', async (_e, { filePath }) => {
    if (!filePath) return false;
    const resolved = path.resolve(filePath);
    const allowed =
      exportedFilesSession.has(resolved) ||
      isPathInside(resolved, appConfig.exportFolder);
    if (!allowed || !fs.existsSync(resolved)) return false;

    return new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-Command',
          'Set-Clipboard -LiteralPath $env:CLIPDECK_COPY_PATH',
        ],
        {
          windowsHide: true,
          env: { ...process.env, CLIPDECK_COPY_PATH: resolved },
        }
      );
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
  });
}

// Ensure single instance so clicking the taskbar/desktop shortcut brings the tray app to front
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    await initUserDataDirs();
    await loadConfig();
    capabilities = await media.checkCapabilities();
    registerClipMediaProtocol();
    registerIpcHandlers();
    setupSystemTray();
    createWindow();
    await restartLibraryWatcher();
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  closeAllLibraryWatchers().catch(() => {});
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    closeAllLibraryWatchers().catch(() => {});
    app.quit();
  }
});
