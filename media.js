const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');

function computeClipId(filePath) {
  const norm = path.resolve(filePath).toLowerCase();
  return crypto.createHash('sha1').update(norm).digest('hex').slice(0, 16);
}

function computeMediaKey(filePath, size, mtimeMs) {
  const norm = path.resolve(filePath).toLowerCase();
  const payload = `${norm}|${size}|${Math.floor(mtimeMs)}`;
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16);
}

function parseRational(str) {
  if (!str || typeof str !== 'string') return null;
  const parts = str.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return { num, den, value: num / den };
    }
    return null;
  }
  const val = Number(str);
  if (Number.isFinite(val) && val > 0) {
    return { num: Math.round(val * 1000), den: 1000, value: val };
  }
  return null;
}

function normalizeFps(avgStr, rStr) {
  const avg = parseRational(avgStr);
  const r = parseRational(rStr);
  let chosen = null;
  if (avg && avg.value >= 5 && avg.value <= 240) {
    chosen = avg;
  } else if (r && r.value >= 5 && r.value <= 240) {
    chosen = r;
  } else {
    chosen = { num: 60, den: 1, value: 60 };
  }

  // Snap common broadcast/OBS rates cleanly for FCPXML compatibility
  const common = [
    { val: 23.976, num: 24000, den: 1001 },
    { val: 24, num: 24, den: 1 },
    { val: 25, num: 25, den: 1 },
    { val: 29.97, num: 30000, den: 1001 },
    { val: 30, num: 30, den: 1 },
    { val: 50, num: 50, den: 1 },
    { val: 59.94, num: 60000, den: 1001 },
    { val: 60, num: 60, den: 1 },
    { val: 120, num: 120, den: 1 },
  ];
  for (const c of common) {
    if (Math.abs(chosen.value - c.val) < 0.08) {
      return { fps: c.val, num: c.num, den: c.den };
    }
  }
  const rounded = Math.max(1, Math.round(chosen.value));
  return { fps: Number(chosen.value.toFixed(3)), num: rounded, den: 1 };
}

function runProcess(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      ...options,
    });
    let stdout = '';
    let stderr = '';
    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
    }
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

async function testHardwareEncoder(encoderName) {
  try {
    const res = await runProcess('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'lavfi',
      '-i', 'color=c=black:s=256x256:d=0.04',
      '-frames:v', '1',
      '-c:v', encoderName,
      '-pix_fmt', 'yuv420p',
      '-f', 'null',
      '-',
    ]);
    return res.code === 0;
  } catch (_) {
    return false;
  }
}

async function checkCapabilities() {
  const result = {
    ffmpeg: false,
    ffprobe: false,
    nvenc: false,
    amf: false,
    qsv: false,
    libx264: false,
    preferredHwEncoder: null,
    preferredHwLabel: 'CPU (libx264)',
    whisperFilter: false,
    ffmpegVersion: '',
  };
  try {
    const v = await runProcess('ffmpeg', ['-version']);
    if (v.code === 0) {
      result.ffmpeg = true;
      result.ffmpegVersion = (v.stdout.split(/\r?\n/)[0] || '').trim();
    }
  } catch (_) {}

  try {
    const p = await runProcess('ffprobe', ['-version']);
    if (p.code === 0) {
      result.ffprobe = true;
    }
  } catch (_) {}

  if (result.ffmpeg) {
    try {
      const enc = await runProcess('ffmpeg', ['-hide_banner', '-encoders']);
      if (enc.code === 0) {
        const hasNvenc = /\bh264_nvenc\b/.test(enc.stdout);
        const hasAmf = /\bh264_amf\b/.test(enc.stdout);
        const hasQsv = /\bh264_qsv\b/.test(enc.stdout);
        result.libx264 = /\blibx264\b/.test(enc.stdout);

        // Probe real GPU availability so NVIDIA, AMD, and Intel users each get their native encoder
        const candidates = [
          { name: 'h264_nvenc', key: 'nvenc', label: 'NVIDIA NVENC', compiled: hasNvenc },
          { name: 'h264_amf', key: 'amf', label: 'AMD AMF', compiled: hasAmf },
          { name: 'h264_qsv', key: 'qsv', label: 'Intel QuickSync', compiled: hasQsv },
        ];
        for (const c of candidates) {
          if (!c.compiled) continue;
          const works = await testHardwareEncoder(c.name);
          if (works) {
            result[c.key] = true;
            result.preferredHwEncoder = c.name;
            result.preferredHwLabel = c.label;
            break;
          }
        }
      }
    } catch (_) {}

    try {
      const flt = await runProcess('ffmpeg', ['-hide_banner', '-filters']);
      if (flt.code === 0) {
        result.whisperFilter = /\bwhisper\b/.test(flt.stdout);
      }
    } catch (_) {}
  }
  return result;
}

async function probeClip(filePath, mediaKey, cacheDirs) {
  const cachePath = path.join(cacheDirs.probes, `${mediaKey}.json`);
  try {
    const raw = await fsp.readFile(cachePath, 'utf8');
    const cached = JSON.parse(raw);
    if (cached && typeof cached.duration === 'number') {
      return cached;
    }
  } catch (_) {}

  const res = await runProcess('ffprobe', [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  if (res.code !== 0) {
    throw new Error(`ffprobe failed (${res.code}): ${res.stderr.trim()}`);
  }

  const data = JSON.parse(res.stdout || '{}');
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const format = data.format || {};

  const videoStream = streams.find((s) => s.codec_type === 'video') || null;
  const audioStreams = streams.filter((s) => s.codec_type === 'audio');

  const duration =
    Number(format.duration) ||
    Number(videoStream && videoStream.duration) ||
    Number(audioStreams[0] && audioStreams[0].duration) ||
    0;

  const fpsInfo = normalizeFps(
    videoStream && videoStream.avg_frame_rate,
    videoStream && videoStream.r_frame_rate
  );

  const audioTracks = audioStreams.map((s, idx) => {
    const tags = s.tags || {};
    let embeddedName = tags.title || tags.name || tags.handler_name || '';
    if (/^soundhandler$/i.test(embeddedName.trim())) embeddedName = '';
    return {
      audioIndex: idx,
      streamIndex: s.index,
      codec: s.codec_name || 'aac',
      channels: Number(s.channels) || 2,
      channelLayout: s.channel_layout || 'stereo',
      sampleRate: Number(s.sample_rate) || 48000,
      bitRate: Number(s.bit_rate) || 0,
      embeddedName: embeddedName.trim(),
    };
  });

  const probeResult = {
    duration: Number.isFinite(duration) ? duration : 0,
    width: videoStream ? Number(videoStream.width) || 0 : 0,
    height: videoStream ? Number(videoStream.height) || 0 : 0,
    fps: fpsInfo.fps,
    fpsNum: fpsInfo.num,
    fpsDen: fpsInfo.den,
    videoCodec: videoStream ? videoStream.codec_name || 'h264' : '',
    bitRate: Number(format.bit_rate) || 0,
    size: Number(format.size) || 0,
    audioTracks,
  };

  try {
    await fsp.mkdir(cacheDirs.probes, { recursive: true });
    await fsp.writeFile(cachePath, JSON.stringify(probeResult), 'utf8');
  } catch (_) {}

  return probeResult;
}

class ThumbnailQueue {
  constructor(cacheDirs, maxConcurrency = 2) {
    this.cacheDirs = cacheDirs;
    this.maxConcurrency = maxConcurrency;
    this.queue = [];
    this.pendingKeys = new Set();
    this.activeCount = 0;
    this.paused = false;
    this.generation = 0;
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this._pump();
  }

  getThumbnailPath(mediaKey) {
    return path.join(this.cacheDirs.thumbnails, `${mediaKey}.jpg`);
  }

  hasCachedThumbnail(mediaKey) {
    return fs.existsSync(this.getThumbnailPath(mediaKey));
  }

  clear() {
    this.generation += 1;
    this.queue = [];
    this.pendingKeys.clear();
  }

  enqueue(job, highPriority = false) {
    const { mediaKey } = job;
    if (this.hasCachedThumbnail(mediaKey)) {
      if (job.onReady) job.onReady(this.getThumbnailPath(mediaKey), null);
      return;
    }
    if (this.pendingKeys.has(mediaKey)) {
      if (highPriority) {
        const idx = this.queue.findIndex((item) => item.mediaKey === mediaKey);
        if (idx > 0) {
          const [item] = this.queue.splice(idx, 1);
          this.queue.unshift(item);
        }
      }
      return;
    }
    this.pendingKeys.add(mediaKey);
    const wrapped = { ...job, gen: this.generation };
    if (highPriority) {
      this.queue.unshift(wrapped);
    } else {
      this.queue.push(wrapped);
    }
    this._pump();
  }

  _pump() {
    if (this.paused) return;
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift();
      this.activeCount += 1;
      this._process(job).finally(() => {
        this.activeCount -= 1;
        this.pendingKeys.delete(job.mediaKey);
        this._pump();
      });
    }
  }

  async _process(job) {
    const outPath = this.getThumbnailPath(job.mediaKey);
    const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp.jpg`;
    try {
      await fsp.mkdir(this.cacheDirs.thumbnails, { recursive: true });

      // Probe lightly if duration/meta missing so cards get real duration/resolution/track count
      let probeData = null;
      if (job.needProbe) {
        try {
          probeData = await probeClip(job.filePath, job.mediaKey, this.cacheDirs);
        } catch (_) {}
      }

      if (job.gen !== this.generation) return;

      const dur = (probeData && probeData.duration) || job.duration || 0;
      const seekSec = dur > 5 ? Math.min(dur * 0.2, 5.0) : dur > 1 ? dur * 0.15 : 0;

      const runThumb = async (ss) => {
        const args = [
          '-y',
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', ss.toFixed(2),
          '-i', job.filePath,
          '-vframes', '1',
          '-vf', 'scale=480:-2:flags=fast_bilinear',
          '-q:v', '4',
          tmpPath,
        ];
        return runProcess('ffmpeg', args);
      };

      let res = await runThumb(seekSec);
      if (res.code !== 0 || !fs.existsSync(tmpPath) || fs.statSync(tmpPath).size < 200) {
        if (seekSec > 0) {
          res = await runThumb(0);
        }
      }

      if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 200) {
        await fsp.rename(tmpPath, outPath).catch(async () => {
          await fsp.copyFile(tmpPath, outPath);
          await fsp.unlink(tmpPath).catch(() => {});
        });
        if (job.gen === this.generation && job.onReady) {
          job.onReady(outPath, probeData);
        }
      } else {
        await fsp.unlink(tmpPath).catch(() => {});
        if (job.gen === this.generation && job.onReady) {
          job.onReady(null, probeData);
        }
      }
    } catch (_) {
      await fsp.unlink(tmpPath).catch(() => {});
    }
  }
}

const activeProxyJobs = new Map(); // mediaKey -> { promise, listeners: Set, lastPct, lastStage }

function hasCachedProxies(mediaKey, probeData, cacheDirs) {
  if (!mediaKey || !probeData || !cacheDirs) return false;
  const tracks = Array.isArray(probeData.audioTracks) ? probeData.audioTracks : [];
  if (tracks.length === 0) return true;
  const waveformPath = path.join(cacheDirs.waveforms, `${mediaKey}.json`);
  if (!fs.existsSync(waveformPath)) return false;
  const proxyDir = path.join(cacheDirs.proxies, mediaKey);
  return tracks.every((t) => {
    const p = path.join(proxyDir, `track_${t.audioIndex}.m4a`);
    try {
      return fs.existsSync(p) && fs.statSync(p).size > 256;
    } catch (_) {
      return false;
    }
  });
}

async function extractWaveformFromAudio(audioPath, buckets = 260) {
  return new Promise((resolve) => {
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-i', audioPath,
        '-ac', '1',
        '-ar', '2000',
        '-f', 'f32le',
        'pipe:1',
      ],
      { windowsHide: true }
    );

    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', () => resolve(new Array(buckets).fill(0.05)));
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      const totalSamples = Math.floor(buf.length / 4);
      if (totalSamples < buckets) {
        resolve(new Array(buckets).fill(0.05));
        return;
      }
      const samplesPerBucket = totalSamples / buckets;
      const peaks = new Array(buckets);
      let globalMax = 0.001;

      for (let b = 0; b < buckets; b++) {
        const start = Math.floor(b * samplesPerBucket);
        const end = Math.min(totalSamples, Math.floor((b + 1) * samplesPerBucket));
        let sumSq = 0;
        let maxAbs = 0;
        let count = 0;
        // Stride by 2 for speed if bucket is huge
        const step = end - start > 400 ? 2 : 1;
        for (let i = start; i < end; i += step) {
          const val = Math.abs(buf.readFloatLE(i * 4));
          if (val > maxAbs) maxAbs = val;
          sumSq += val * val;
          count++;
        }
        const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
        // Blend RMS and peak so reactions & gunfire both pop clearly
        const level = rms * 0.65 + maxAbs * 0.35;
        peaks[b] = level;
        if (level > globalMax) globalMax = level;
      }

      // Normalize softly while preserving relative quiet vs loud feel
      const normFactor = Math.max(globalMax, 0.15);
      for (let b = 0; b < buckets; b++) {
        peaks[b] = Number(Math.min(1, peaks[b] / normFactor).toFixed(3));
      }
      resolve(peaks);
    });
  });
}

async function extractAudioProxies(filePath, mediaKey, probeData, cacheDirs, onProgress) {
  const tracks = (probeData && probeData.audioTracks) || [];
  const proxyDir = path.join(cacheDirs.proxies, mediaKey);
  const waveformPath = path.join(cacheDirs.waveforms, `${mediaKey}.json`);

  if (tracks.length === 0) {
    return { tracks: [], waveforms: [] };
  }

  const getTrackProxyPath = (idx) => path.join(proxyDir, `track_${idx}.m4a`);

  const allProxiesReady = tracks.every((t) => {
    const p = getTrackProxyPath(t.audioIndex);
    return fs.existsSync(p) && fs.statSync(p).size > 256;
  });

  if (allProxiesReady && fs.existsSync(waveformPath)) {
    try {
      const wf = JSON.parse(await fsp.readFile(waveformPath, 'utf8'));
      return {
        tracks: tracks.map((t) => ({
          ...t,
          proxyPath: getTrackProxyPath(t.audioIndex),
        })),
        waveforms: wf,
      };
    } catch (_) {}
  }

  if (activeProxyJobs.has(mediaKey)) {
    const existing = activeProxyJobs.get(mediaKey);
    if (onProgress) {
      existing.listeners.add(onProgress);
      if (existing.lastPct > 0) {
        onProgress(existing.lastPct, existing.lastStage);
      }
    }
    return existing.promise;
  }

  const jobEntry = {
    promise: null,
    listeners: new Set(onProgress ? [onProgress] : []),
    lastPct: 0,
    lastStage: 'Extracting audio tracks...',
  };

  const emitProgress = (pct, stage) => {
    jobEntry.lastPct = pct;
    jobEntry.lastStage = stage;
    for (const fn of jobEntry.listeners) {
      try {
        fn(pct, stage);
      } catch (_) {}
    }
  };

  const promise = (async () => {
    try {
      await fsp.mkdir(proxyDir, { recursive: true });
      await fsp.mkdir(cacheDirs.waveforms, { recursive: true });

      const missingTracks = tracks.filter((t) => {
        const p = getTrackProxyPath(t.audioIndex);
        return !fs.existsSync(p) || fs.statSync(p).size <= 256;
      });

      if (missingTracks.length > 0) {
        // Extract ALL missing tracks in ONE single FFmpeg read pass over the source file!
        const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', filePath];
        const tmpFiles = [];

        for (const t of missingTracks) {
          const outFile = getTrackProxyPath(t.audioIndex);
          const tmpFile = `${outFile}.tmp.m4a`;
          tmpFiles.push({ tmpFile, outFile });
          args.push(
            '-map', `0:a:${t.audioIndex}`,
            '-vn', '-sn', '-dn',
            '-c:a', 'aac',
            '-b:a', '96k',
            '-ac', '2',
            '-ar', '48000',
            '-movflags', '+faststart',
            tmpFile
          );
        }

        args.push('-progress', 'pipe:1', '-nostats');

        const durationUs = Math.max(1, (probeData.duration || 1) * 1e6);

        await new Promise((resolve, reject) => {
          const child = spawn('ffmpeg', args, { windowsHide: true });
          let stderr = '';
          let buf = '';
          child.stdout.on('data', (chunk) => {
            buf += chunk.toString();
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            for (const line of lines) {
              if (line.startsWith('out_time_us=')) {
                const us = Number(line.slice(12));
                if (Number.isFinite(us)) {
                  const pct = Math.min(92, Math.max(0, Math.round((us / durationUs) * 90)));
                  emitProgress(pct, 'Extracting audio tracks...');
                }
              }
            }
          });
          child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          child.on('error', reject);
          child.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`Audio proxy extraction failed (${code}): ${stderr.trim()}`));
          });
        });

        for (const { tmpFile, outFile } of tmpFiles) {
          if (fs.existsSync(tmpFile)) {
            await fsp.rename(tmpFile, outFile).catch(async () => {
              await fsp.copyFile(tmpFile, outFile);
              await fsp.unlink(tmpFile).catch(() => {});
            });
          }
        }
      }

      emitProgress(94, 'Generating waveform...');

      // Generate lightweight waveforms from local NVMe proxies (fast!)
      const waveforms = [];
      for (const t of tracks) {
        const proxyPath = getTrackProxyPath(t.audioIndex);
        if (fs.existsSync(proxyPath)) {
          const peaks = await extractWaveformFromAudio(proxyPath, 260);
          waveforms.push(peaks);
        } else {
          waveforms.push(new Array(260).fill(0.05));
        }
      }

      await fsp.writeFile(waveformPath, JSON.stringify(waveforms), 'utf8').catch(() => {});
      emitProgress(100, 'Ready');

      return {
        tracks: tracks.map((t) => ({
          ...t,
          proxyPath: getTrackProxyPath(t.audioIndex),
        })),
        waveforms,
      };
    } finally {
      activeProxyJobs.delete(mediaKey);
    }
  })();

  jobEntry.promise = promise;
  activeProxyJobs.set(mediaKey, jobEntry);
  return promise;
}

class AudioPrecacheQueue {
  constructor(cacheDirs, callbacks = {}) {
    this.cacheDirs = cacheDirs;
    this.onClipCached = callbacks.onClipCached || null;
    this.onStatusChange = callbacks.onStatusChange || null;
    this.queue = [];
    this.activeMediaKey = null;
    this.paused = false;
    this.generation = 0;
  }

  _emitStatus() {
    if (!this.onStatusChange) return;
    const active = this.activeMediaKey ? 1 : 0;
    const pending = this.queue.length + active;
    this.onStatusChange({ active: active > 0, pending });
  }

  clear() {
    this.generation += 1;
    this.queue = [];
    this._emitStatus();
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this._pump();
  }

  setTargets(jobs) {
    // Replace pending queue with currently on-screen clips in display order
    const seen = new Set();
    const next = [];
    for (const job of jobs || []) {
      if (!job || !job.mediaKey) continue;
      if (job.mediaKey === this.activeMediaKey) continue;
      if (seen.has(job.mediaKey)) continue;
      seen.add(job.mediaKey);
      next.push({ ...job, gen: this.generation });
    }
    this.queue = next;
    this._emitStatus();
    this._pump();
  }

  _pump() {
    if (this.paused || this.activeMediaKey || this.queue.length === 0) {
      return;
    }

    const job = this.queue.shift();
    this.activeMediaKey = job.mediaKey;
    this._emitStatus();

    this._process(job).finally(() => {
      this.activeMediaKey = null;
      this._emitStatus();
      this._pump();
    });
  }

  async _process(job) {
    try {
      const probe = await probeClip(job.filePath, job.mediaKey, this.cacheDirs);
      if (job.gen !== this.generation) return;

      if (!hasCachedProxies(job.mediaKey, probe, this.cacheDirs)) {
        await extractAudioProxies(job.filePath, job.mediaKey, probe, this.cacheDirs, null);
      }

      if (job.gen === this.generation && this.onClipCached) {
        this.onClipCached(job.clipId, probe);
      }
    } catch (_) {
      // Silently ignore unreadable/offline files during background pre-cache
    }
  }
}

function computeKeptSegments(duration, trimStart, trimEnd, cutSegments = []) {
  const dur = Math.max(0, Number(duration) || 0);
  if (dur <= 0) return [];
  const start = Math.max(0, Math.min(dur, Number(trimStart) || 0));
  const end = Math.max(start, Math.min(dur, Number.isFinite(Number(trimEnd)) && Number(trimEnd) > 0 ? Number(trimEnd) : dur));
  if (end - start < 0.05) return [{ start, end: Math.min(dur, start + 0.05) }];

  const validCuts = (Array.isArray(cutSegments) ? cutSegments : [])
    .filter((c) => c && c.enabled !== false)
    .map((c) => ({
      start: Math.max(start, Math.min(end, Number(c.start) || 0)),
      end: Math.max(start, Math.min(end, Number(c.end) || 0)),
    }))
    .filter((c) => c.end - c.start >= 0.05)
    .sort((a, b) => a.start - b.start);

  // Merge overlapping cuts
  const mergedCuts = [];
  for (const cut of validCuts) {
    const last = mergedCuts[mergedCuts.length - 1];
    if (last && cut.start <= last.end + 0.02) {
      last.end = Math.max(last.end, cut.end);
    } else {
      mergedCuts.push({ ...cut });
    }
  }

  const kept = [];
  let cursor = start;
  for (const cut of mergedCuts) {
    if (cut.start - cursor >= 0.05) {
      kept.push({ start: cursor, end: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (end - cursor >= 0.05) {
    kept.push({ start: cursor, end });
  }

  return kept.length > 0 ? kept : [{ start, end }];
}

function getEffectiveAudioTracks(audioTracks, mixerTracks = {}) {
  const tracks = Array.isArray(audioTracks) ? audioTracks : [];
  const list = tracks.map((t) => {
    const cfg = mixerTracks[t.audioIndex] || mixerTracks[String(t.audioIndex)] || {};
    return {
      audioIndex: t.audioIndex,
      streamIndex: t.streamIndex,
      volume: typeof cfg.volume === 'number' ? Math.max(0, Math.min(2, cfg.volume)) : 1,
      muted: Boolean(cfg.muted),
      solo: Boolean(cfg.solo),
      label: cfg.label || t.embeddedName || `Track ${t.audioIndex + 1}`,
    };
  });

  const anySolo = list.some((t) => t.solo);
  return list.map((t) => {
    const active = (anySolo ? t.solo : !t.muted) && t.volume > 0.001;
    return { ...t, active, effectiveVolume: active ? t.volume : 0 };
  });
}

function sanitizeFilename(name) {
  return String(name || 'clip')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110) || 'clip';
}

async function getUniqueOutputPath(outputDir, baseName, ext) {
  await fsp.mkdir(outputDir, { recursive: true });
  const safe = sanitizeFilename(baseName);
  let candidate = path.join(outputDir, `${safe}${ext}`);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(outputDir, `${safe} (${n})${ext}`);
    n += 1;
  }
  return candidate;
}

function buildAudioMixFilter(activeTracks, inputPrefix = '0:a', outLabel = 'aout', resetPts = true) {
  if (activeTracks.length === 0) return null;
  const parts = [];
  const labels = [];
  const resampleFilter = resetPts
    ? 'aresample=48000:async=1:first_pts=0'
    : 'aresample=48000:async=1';

  activeTracks.forEach((t, i) => {
    const lbl = `atrk${i}`;
    parts.push(
      `[${inputPrefix}:${t.audioIndex}]${resampleFilter},aformat=sample_rates=48000:channel_layouts=stereo:sample_fmts=fltp,volume=${t.effectiveVolume.toFixed(4)}[${lbl}]`
    );
    labels.push(`[${lbl}]`);
  });

  const tail = resetPts
    ? 'alimiter=limit=0.95:level=disabled,asetpts=PTS-STARTPTS'
    : 'alimiter=limit=0.95:level=disabled';

  if (activeTracks.length === 1) {
    parts.push(`${labels[0]}${tail}[${outLabel}]`);
  } else {
    parts.push(
      `${labels.join('')}amix=inputs=${activeTracks.length}:duration=longest:dropout_transition=0:normalize=0,${tail}[${outLabel}]`
    );
  }
  return parts.join(';');
}

const activeExports = new Map();

function cancelExport(jobId) {
  const child = activeExports.get(jobId);
  if (child && !child.killed) {
    try {
      child.kill('SIGTERM');
    } catch (_) {}
    return true;
  }
  return false;
}

function runFfmpegWithProgress(jobId, args, totalDurationSec, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { windowsHide: true });
    activeExports.set(jobId, child);
    let stderr = '';
    let buf = '';
    const totalUs = Math.max(1, totalDurationSec * 1e6);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice(12));
          if (Number.isFinite(us) && onProgress) {
            const pct = Math.min(99, Math.max(0, Math.round((us / totalUs) * 100)));
            onProgress(pct);
          }
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      activeExports.delete(jobId);
      reject(err);
    });

    child.on('close', (code, signal) => {
      activeExports.delete(jobId);
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        reject(new Error('Export cancelled'));
      } else if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(-600).trim()}`));
      }
    });
  });
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function pathToFileUrl(winPath) {
  const resolved = path.resolve(winPath);
  if (resolved.startsWith('\\\\')) {
    // UNC path \\server\share\dir\file.mp4 -> file://server/share/dir/file.mp4
    const withoutSlashes = resolved.slice(2).replace(/\\/g, '/');
    const encoded = withoutSlashes
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file://${encoded}`;
  }
  // Drive letter C:\dir\file.mp4 -> file:///C:/dir/file.mp4
  const forward = resolved.replace(/\\/g, '/');
  const encoded = forward
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return `file:///${encoded}`;
}

function secondsToFcpxmlTime(sec, fpsNum, fpsDen) {
  // Represent as exact frame multiple: (frames * fpsDen) / fpsNum s
  const frames = Math.max(0, Math.round((sec * fpsNum) / fpsDen));
  const num = frames * fpsDen;
  return `${num}/${fpsNum}s`;
}

function generateFcpxml({ clip, probe, keptSegments, effectiveTracks, markers = [], title }) {
  const fpsNum = probe.fpsNum || 60;
  const fpsDen = probe.fpsDen || 1;
  const width = probe.width || 1920;
  const height = probe.height || 1080;
  const totalDurSec = probe.duration || 0;
  const totalKeptSec = keptSegments.reduce((acc, s) => acc + (s.end - s.start), 0);
  const srcUrl = pathToFileUrl(clip.filePath);
  const clipName = title || clip.title || path.parse(clip.filePath).name;
  const audioCount = effectiveTracks.length;
  const totalChannels = effectiveTracks.reduce((sum, t, idx) => {
    const raw = (probe.audioTracks && probe.audioTracks[idx]) || {};
    return sum + (raw.channels || 2);
  }, 0);

  const frameDuration = `${fpsDen}/${fpsNum}s`;
  const assetDuration = secondsToFcpxmlTime(totalDurSec, fpsNum, fpsDen);
  const seqDuration = secondsToFcpxmlTime(totalKeptSec, fpsNum, fpsDen);

  const validMarkers = Array.isArray(markers)
    ? markers
        .filter((m) => m && Number.isFinite(Number(m.time)))
        .sort((a, b) => Number(a.time) - Number(b.time))
    : [];

  let runningOffsetFrames = 0;
  const clipNodes = keptSegments.map((seg, segIdx) => {
    const startFrames = Math.max(0, Math.round((seg.start * fpsNum) / fpsDen));
    const durFrames = Math.max(1, Math.round(((seg.end - seg.start) * fpsNum) / fpsDen));
    const offsetStr = `${runningOffsetFrames * fpsDen}/${fpsNum}s`;
    const startStr = `${startFrames * fpsDen}/${fpsNum}s`;
    const durStr = `${durFrames * fpsDen}/${fpsNum}s`;
    runningOffsetFrames += durFrames;

    const channelSources = effectiveTracks
      .map((t, idx) => {
        const srcCh = `${idx * 2 + 1}, ${idx * 2 + 2}`;
        const db = t.effectiveVolume <= 0.001 ? -96 : Number((20 * Math.log10(t.effectiveVolume)).toFixed(2));
        const enabledAttr = t.active ? '1' : '0';
        return `              <audio-channel-source srcCh="${srcCh}" role="dialogue.${escapeXml(sanitizeFilename(t.label).toLowerCase())}" enabled="${enabledAttr}">
                <adjust-volume amount="${db}dB"/>
              </audio-channel-source>`;
      })
      .join('\n');

    const segMarkers = validMarkers
      .filter((m) => m.time >= seg.start - 0.05 && m.time <= seg.end + 0.05)
      .map((m) => {
        const mTime = Math.max(seg.start, Math.min(seg.end, Number(m.time)));
        const mStartStr = secondsToFcpxmlTime(mTime, fpsNum, fpsDen);
        const typeTag = m.type ? `[${String(m.type).toUpperCase()}] ` : '';
        const text = `${typeTag}${m.label || 'Marker'}`.trim();
        return `              <marker start="${mStartStr}" duration="${frameDuration}" value="${escapeXml(text)}"/>`;
      })
      .join('\n');

    return `            <asset-clip ref="r2" offset="${offsetStr}" name="${escapeXml(clipName)}${keptSegments.length > 1 ? ` (Part ${segIdx + 1})` : ''}" start="${startStr}" duration="${durStr}" format="r1" tcFormat="NDF">
${channelSources}${segMarkers ? `\n${segMarkers}` : ''}
            </asset-clip>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="FFVideoFormat${height}p${Math.round(probe.fps || 60)}" frameDuration="${frameDuration}" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>
    <asset id="r2" name="${escapeXml(path.basename(clip.filePath))}" start="0s" duration="${assetDuration}" hasVideo="1" format="r1" hasAudio="${audioCount > 0 ? '1' : '0'}" audioSources="${audioCount}" audioChannels="${Math.max(2, totalChannels)}" audioRate="48000">
      <media-rep kind="original-media" src="${escapeXml(srcUrl)}"/>
    </asset>
  </resources>
  <library>
    <event name="ClipDeck Handoff">
      <project name="${escapeXml(clipName)}">
        <sequence format="r1" duration="${seqDuration}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
${clipNodes.join('\n')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

async function exportClip(jobId, options, onProgress) {
  const { clip, probe, editState, mode, preset, outputDir, customFilename, capabilities } = options;
  const keptSegments = computeKeptSegments(
    probe.duration,
    editState.trimStart,
    editState.trimEnd,
    editState.cutSegments
  );
  const keptDuration = keptSegments.reduce((acc, s) => acc + (s.end - s.start), 0);
  if (keptDuration <= 0.04) {
    throw new Error('Kept duration is too short to export.');
  }

  const effectiveTracks = getEffectiveAudioTracks(probe.audioTracks, editState.mixer);
  const activeTracks = effectiveTracks.filter((t) => t.active);

  const baseTitle = customFilename || editState.title || path.parse(clip.filePath).name;

  // Mode 4: DaVinci Resolve FCPXML Handoff
  if (mode === 'fcpxml') {
    const outPath = await getUniqueOutputPath(outputDir, `${baseTitle}_Resolve`, '.fcpxml');
    const xml = generateFcpxml({
      clip,
      probe,
      keptSegments,
      effectiveTracks,
      markers: editState.markers || [],
      title: baseTitle,
    });
    await fsp.writeFile(outPath, xml, 'utf8');
    if (onProgress) onProgress(100);
    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      fileSize: stat.size,
      mode,
      encoderUsed: 'FCPXML 1.10',
      duration: keptDuration,
    };
  }

  // Helper to concat multiple copy segments via temp files
  const runMultiSegmentCopy = async (buildSegArgs, finalOutPath) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clipdeck-seg-'));
    try {
      const segFiles = [];
      let completedDur = 0;
      for (let i = 0; i < keptSegments.length; i++) {
        const seg = keptSegments[i];
        const segDur = seg.end - seg.start;
        const segOut = path.join(tmpDir, `seg_${i}.mp4`);
        segFiles.push(segOut);
        const segArgs = buildSegArgs(seg, segOut);
        await runFfmpegWithProgress(jobId, segArgs, segDur, (pct) => {
          const overall = Math.min(95, Math.round(((completedDur + (segDur * pct) / 100) / keptDuration) * 95));
          if (onProgress) onProgress(overall);
        });
        completedDur += segDur;
      }

      const listPath = path.join(tmpDir, 'list.txt');
      const listContent = segFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n');
      await fsp.writeFile(listPath, listContent, 'utf8');

      await runFfmpegWithProgress(
        jobId,
        [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'concat', '-safe', '0', '-i', listPath,
          '-map', '0',
          '-c', 'copy',
          '-movflags', '+faststart',
          '-progress', 'pipe:1', '-nostats',
          finalOutPath,
        ],
        keptDuration,
        (pct) => {
          if (onProgress) onProgress(95 + Math.round(pct * 0.05));
        }
      );
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  };

  // Mode 1: Full Quality + Mixed Audio (Default) — stream-copy video + mixed AAC 256k
  if (mode === 'full_mixed') {
    const outPath = await getUniqueOutputPath(outputDir, `${baseTitle}_ClipDeck`, '.mp4');
    const mixFilter = buildAudioMixFilter(activeTracks, '0:a', 'aout');

    const buildSingleArgs = (seg, targetFile) => {
      const dur = seg.end - seg.start;
      const args = [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-ss', seg.start.toFixed(3),
        '-i', clip.filePath,
        '-t', dur.toFixed(3),
      ];
      if (mixFilter) {
        args.push(
          '-filter_complex', mixFilter,
          '-map', '0:v:0',
          '-map', '[aout]',
          '-c:v', 'copy',
          '-c:a', 'aac',
          '-b:a', '256k',
          '-ar', '48000',
          '-ac', '2'
        );
      } else {
        args.push('-map', '0:v:0', '-c:v', 'copy', '-an');
      }
      args.push(
        '-avoid_negative_ts', 'make_zero',
        '-movflags', '+faststart',
        '-progress', 'pipe:1', '-nostats',
        targetFile
      );
      return args;
    };

    if (keptSegments.length === 1) {
      await runFfmpegWithProgress(jobId, buildSingleArgs(keptSegments[0], outPath), keptDuration, onProgress);
    } else {
      await runMultiSegmentCopy(buildSingleArgs, outPath);
    }

    if (onProgress) onProgress(100);
    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      fileSize: stat.size,
      mode,
      encoderUsed: 'Stream Copy + AAC 256k',
      duration: keptDuration,
    };
  }

  // Mode 3: Lossless Trim (Raw Tracks) — pure stream copy keeping selected unmuted tracks
  if (mode === 'lossless') {
    const outPath = await getUniqueOutputPath(outputDir, `${baseTitle}_Lossless`, '.mp4');
    const buildSingleArgs = (seg, targetFile) => {
      const dur = seg.end - seg.start;
      const args = [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-ss', seg.start.toFixed(3),
        '-i', clip.filePath,
        '-t', dur.toFixed(3),
        '-map', '0:v:0',
      ];
      if (activeTracks.length > 0) {
        for (const t of activeTracks) {
          args.push('-map', `0:a:${t.audioIndex}`);
        }
      } else {
        args.push('-an');
      }
      args.push(
        '-c', 'copy',
        '-map_metadata', '0',
        '-avoid_negative_ts', 'make_zero',
        '-movflags', '+faststart',
        '-progress', 'pipe:1', '-nostats',
        targetFile
      );
      return args;
    };

    if (keptSegments.length === 1) {
      await runFfmpegWithProgress(jobId, buildSingleArgs(keptSegments[0], outPath), keptDuration, onProgress);
    } else {
      await runMultiSegmentCopy(buildSingleArgs, outPath);
    }

    if (onProgress) onProgress(100);
    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      fileSize: stat.size,
      mode,
      encoderUsed: `Lossless Copy (${activeTracks.length} track${activeTracks.length === 1 ? '' : 's'})`,
      duration: keptDuration,
    };
  }

  // Mode 2: Share Export (Discord Ready) — frame-accurate CFR cut(s), crisp mixed audio, GPU -> libx264 fallback
  const presetMap = {
    high: { suffix: '_High', targetMB: null, audioKbps: 192 },
    discord_10: { suffix: '_Discord10MB', targetMB: 9.2, audioKbps: keptDuration > 75 ? 128 : 160 },
    discord_25: { suffix: '_Discord25MB', targetMB: 23.6, audioKbps: 160 },
    target_50: { suffix: '_50MB', targetMB: 48.0, audioKbps: 192 },
  };
  const chosenPreset = presetMap[preset] || presetMap.discord_10;
  const outPath = await getUniqueOutputPath(outputDir, `${baseTitle}${chosenPreset.suffix}`, '.mp4');

  // Normalize to clean constant frame rate (eliminates VFR 240/1 & 10MHz timescale frame skips in Discord!)
  const sourceFps = Math.max(24, Math.min(60, Math.round(probe.fps || 60)));
  let targetFps = sourceFps >= 48 ? 60 : 30;
  let videoKbps = null;
  let scaleFilter = null;

  if (chosenPreset.targetMB) {
    const totalBits = chosenPreset.targetMB * 1024 * 1024 * 8;
    const audioBits = (activeTracks.length > 0 ? chosenPreset.audioKbps : 0) * 1000 * keptDuration;
    const availVideoBits = Math.max(keptDuration * 350 * 1000, totalBits - audioBits);
    videoKbps = Math.max(350, Math.floor(availVideoBits / keptDuration / 1000));

    // Step down cleanly to 720p and/or 30fps on tight size targets so motion stays fluid with zero skips
    if (videoKbps < 2200 && (probe.height || 1080) > 720) {
      scaleFilter = 'scale=-2:720:flags=lanczos';
    }
    if (videoKbps < 1300 && targetFps > 30) {
      targetFps = 30;
    }
  }

  // Build frame-accurate CFR filter_complex for single or multi-segment cuts
  const filterParts = [];
  const concatInputs = [];
  const hasAudio = activeTracks.length > 0;

  if (keptSegments.length === 1) {
    const vChain = [`fps=${targetFps}`];
    if (scaleFilter) vChain.push(scaleFilter);
    vChain.push('format=yuv420p', 'setpts=PTS-STARTPTS');
    filterParts.push(`[0:v:0]${vChain.join(',')}[vout]`);
    if (hasAudio) {
      filterParts.push(buildAudioMixFilter(activeTracks, '0:a', 'aout', true));
    }
  } else {
    // Multi-segment frame-accurate trim + concat (preserve original PTS until after atrim!)
    if (hasAudio) {
      filterParts.push(buildAudioMixFilter(activeTracks, '0:a', 'amixed', false));
      filterParts.push(
        `[amixed]asplit=${keptSegments.length}${keptSegments.map((_, i) => `[amix${i}]`).join('')}`
      );
    }
    keptSegments.forEach((seg, i) => {
      const vChain = [
        `trim=start=${seg.start.toFixed(4)}:end=${seg.end.toFixed(4)}`,
        `fps=${targetFps}`,
        'setpts=PTS-STARTPTS',
      ];
      if (scaleFilter) vChain.push(scaleFilter);
      vChain.push('format=yuv420p');
      filterParts.push(`[0:v:0]${vChain.join(',')}[v${i}]`);
      concatInputs.push(`[v${i}]`);

      if (hasAudio) {
        filterParts.push(
          `[amix${i}]atrim=start=${seg.start.toFixed(4)}:end=${seg.end.toFixed(4)},asetpts=PTS-STARTPTS[a${i}]`
        );
        concatInputs.push(`[a${i}]`);
      }
    });
    filterParts.push(
      `${concatInputs.join('')}concat=n=${keptSegments.length}:v=1:a=${hasAudio ? 1 : 0}[vout]${hasAudio ? '[aout]' : ''}`
    );
  }

  const buildEncodeArgs = (encoderName) => {
    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    if (keptSegments.length === 1) {
      const seg = keptSegments[0];
      args.push('-ss', seg.start.toFixed(3), '-i', clip.filePath);
    } else {
      args.push('-i', clip.filePath);
    }

    args.push('-filter_complex', filterParts.join(';'));
    args.push('-map', '[vout]');
    if (hasAudio) {
      args.push('-map', '[aout]');
    } else {
      args.push('-an');
    }

    if (keptSegments.length === 1) {
      const seg = keptSegments[0];
      args.push('-t', (seg.end - seg.start).toFixed(3));
    }

    const gopSize = String(targetFps * 2);

    if (encoderName === 'h264_nvenc') {
      args.push(
        '-c:v', 'h264_nvenc',
        '-preset', 'p5',
        '-profile:v', 'high',
        '-level', '4.1',
        '-pix_fmt', 'yuv420p',
        '-g', gopSize,
        '-bf', '2',
        '-rc-lookahead', '20',
        '-spatial-aq', '1',
        '-temporal-aq', '1'
      );
      if (videoKbps) {
        args.push(
          '-rc', 'vbr',
          '-b:v', `${videoKbps}k`,
          '-maxrate', `${Math.round(videoKbps * 1.25)}k`,
          '-bufsize', `${Math.round(videoKbps * 2)}k`
        );
      } else {
        args.push('-rc', 'vbr', '-cq', '20', '-b:v', '0');
      }
    } else if (encoderName === 'h264_amf') {
      args.push(
        '-c:v', 'h264_amf',
        '-quality', 'balanced',
        '-profile:v', 'high',
        '-level', '4.1',
        '-pix_fmt', 'yuv420p',
        '-g', gopSize
      );
      if (videoKbps) {
        args.push(
          '-rc', 'vbr_peak',
          '-b:v', `${videoKbps}k`,
          '-maxrate', `${Math.round(videoKbps * 1.25)}k`,
          '-bufsize', `${Math.round(videoKbps * 2)}k`
        );
      } else {
        args.push('-rc', 'cqp', '-qp_i', '20', '-qp_p', '20');
      }
    } else if (encoderName === 'h264_qsv') {
      args.push(
        '-c:v', 'h264_qsv',
        '-preset', 'medium',
        '-profile:v', 'high',
        '-level', '4.1',
        '-pix_fmt', 'yuv420p',
        '-g', gopSize
      );
      if (videoKbps) {
        args.push(
          '-b:v', `${videoKbps}k`,
          '-maxrate', `${Math.round(videoKbps * 1.25)}k`,
          '-bufsize', `${Math.round(videoKbps * 2)}k`
        );
      } else {
        args.push('-global_quality', '21');
      }
    } else {
      args.push(
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-profile:v', 'high',
        '-level', '4.1',
        '-pix_fmt', 'yuv420p',
        '-g', gopSize
      );
      if (videoKbps) {
        args.push(
          '-b:v', `${videoKbps}k`,
          '-maxrate', `${Math.round(videoKbps * 1.25)}k`,
          '-bufsize', `${Math.round(videoKbps * 2)}k`
        );
      } else {
        args.push('-crf', '20');
      }
    }

    // Standard clean CFR timing + 90kHz MP4 timescale for rock-solid Discord playback
    args.push('-fps_mode', 'cfr', '-r', String(targetFps), '-video_track_timescale', '90000');

    if (hasAudio) {
      args.push('-c:a', 'aac', '-b:a', `${chosenPreset.audioKbps}k`, '-ar', '48000', '-ac', '2');
    }

    args.push(
      '-avoid_negative_ts', 'make_zero',
      '-movflags', '+faststart',
      '-progress', 'pipe:1', '-nostats',
      outPath
    );
    return args;
  };

  let encoderUsed = 'libx264 (CPU)';
  const hwEnc =
    (capabilities && capabilities.preferredHwEncoder) ||
    (capabilities && capabilities.nvenc ? 'h264_nvenc' : null);

  if (hwEnc) {
    try {
      await runFfmpegWithProgress(jobId, buildEncodeArgs(hwEnc), keptDuration, onProgress);
      encoderUsed = `${hwEnc} (GPU)`;
    } catch (err) {
      if (String(err.message).includes('cancelled')) throw err;
      // Clean automatic fallback to universal CPU libx264
      await fsp.unlink(outPath).catch(() => {});
      await runFfmpegWithProgress(jobId, buildEncodeArgs('libx264'), keptDuration, onProgress);
      encoderUsed = 'libx264 (CPU fallback)';
    }
  } else {
    await runFfmpegWithProgress(jobId, buildEncodeArgs('libx264'), keptDuration, onProgress);
    encoderUsed = 'libx264 (CPU)';
  }

  if (onProgress) onProgress(100);
  const stat = await fsp.stat(outPath);
  return {
    outputPath: outPath,
    fileSize: stat.size,
    mode,
    encoderUsed,
    duration: keptDuration,
  };
}

// =========================================================================
// OFFLINE LOCAL WHISPER TRANSCRIPTION (via FFmpeg built-in whisper filter)
// =========================================================================
const WHISPER_MODELS = [
  {
    id: 'tiny.en',
    name: 'Fast English (Tiny)',
    file: 'ggml-tiny.en.bin',
    sizeLabel: '~75 MB',
    lang: 'en',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin',
  },
  {
    id: 'base.en',
    name: 'Balanced English (Base)',
    file: 'ggml-base.en.bin',
    sizeLabel: '~142 MB',
    lang: 'en',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin',
  },
  {
    id: 'base',
    name: 'Multilingual (Base)',
    file: 'ggml-base.bin',
    sizeLabel: '~142 MB',
    lang: 'auto',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
  },
];

function getWhisperModelMeta(modelId) {
  return WHISPER_MODELS.find((m) => m.id === modelId) || WHISPER_MODELS[0];
}

function listWhisperModels(modelsDir) {
  return WHISPER_MODELS.map((m) => {
    const full = path.join(modelsDir, m.file);
    let installed = false;
    let bytes = 0;
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size > 10 * 1024 * 1024) {
        installed = true;
        bytes = st.size;
      }
    } catch (_) {}
    return { ...m, installed, bytes, path: full };
  });
}

function downloadFileWithRedirects(url, destTmpPath, onProgress, redirectDepth = 0) {
  return new Promise((resolve, reject) => {
    if (redirectDepth > 6) {
      reject(new Error('Too many redirects while downloading Whisper model'));
      return;
    }
    const req = https.get(url, { headers: { 'User-Agent': 'ClipDeck/1.1' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).toString();
        downloadFileWithRedirects(nextUrl, destTmpPath, onProgress, redirectDepth + 1)
          .then(resolve)
          .catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Model download failed (HTTP ${res.statusCode})`));
        return;
      }
      const totalBytes = Number(res.headers['content-length']) || 0;
      let downloaded = 0;
      const out = fs.createWriteStream(destTmpPath);
      res.on('data', (chunk) => {
        downloaded += chunk.length;
        if (onProgress) {
          const pct = totalBytes > 0 ? Math.min(99, Math.round((downloaded / totalBytes) * 100)) : 0;
          onProgress({ pct, downloaded, totalBytes });
        }
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => resolve({ downloaded, totalBytes }));
      });
      out.on('error', (err) => {
        out.close(() => reject(err));
      });
    });
    req.on('error', reject);
  });
}

async function downloadWhisperModel(modelId, modelsDir, onProgress) {
  const meta = getWhisperModelMeta(modelId);
  await fsp.mkdir(modelsDir, { recursive: true });
  const finalPath = path.join(modelsDir, meta.file);
  const tmpPath = `${finalPath}.download.tmp`;
  try {
    await downloadFileWithRedirects(meta.url, tmpPath, onProgress);
    await fsp.rename(tmpPath, finalPath).catch(async () => {
      await fsp.copyFile(tmpPath, finalPath);
      await fsp.unlink(tmpPath).catch(() => {});
    });
    if (onProgress) onProgress({ pct: 100, done: true });
    return { ...meta, installed: true, path: finalPath };
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function escapeFfmpegFilterPath(winPath) {
  return path.resolve(winPath).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function parseWhisperJsonOutput(rawText) {
  const segments = [];
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return segments;

  const normalizeSeg = (obj) => {
    if (!obj) return;
    const text = String(obj.text || '').trim();
    if (!text) return;
    // Skip pure silence / blank artifacts like [BLANK_AUDIO]
    if (/^\[(?:BLANK_AUDIO|SILENCE|MUSIC)\]$/i.test(text)) return;

    let start = 0;
    let end = 0;
    if (typeof obj.start === 'number' && typeof obj.end === 'number') {
      // FFmpeg whisper JSON emits milliseconds (or seconds if small float)
      const isMs = obj.end > 1000 && Number.isInteger(obj.start) && Number.isInteger(obj.end);
      start = isMs ? obj.start / 1000 : obj.start;
      end = isMs ? obj.end / 1000 : obj.end;
    } else if (obj.offsets && typeof obj.offsets.from === 'number') {
      start = obj.offsets.from / 1000;
      end = obj.offsets.to / 1000;
    }
    segments.push({
      start: Number(Math.max(0, start).toFixed(2)),
      end: Number(Math.max(start, end).toFixed(2)),
      text,
    });
  };

  // Try whole JSON first (array or { transcription/segments: [...] }), otherwise JSONL lines
  try {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed.segments || parsed.transcription || [parsed];
    for (const item of list) normalizeSeg(item);
    return segments;
  } catch (_) {}

  for (const line of trimmed.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    try {
      normalizeSeg(JSON.parse(l));
    } catch (_) {}
  }
  return segments;
}

async function transcribeClip({ filePath, mediaKey, probe, editState, trackMode, modelId, modelsDir, cacheDirs }, onProgress) {
  const models = listWhisperModels(modelsDir);
  const chosenModel =
    (modelId && models.find((m) => m.id === modelId && m.installed)) ||
    models.find((m) => m.installed);

  if (!chosenModel) {
    throw new Error('No local Whisper voice model installed. Download one in Transcript or Settings first.');
  }

  // Ensure fast local NVMe audio proxies exist so we never re-read huge NAS videos
  if (onProgress) onProgress(8, 'Preparing local audio tracks...');
  const proxyResult = await extractAudioProxies(filePath, mediaKey, probe, cacheDirs, null);
  const effectiveTracks = getEffectiveAudioTracks(probe.audioTracks, (editState && editState.mixer) || {});

  let selectedTracks = [];
  if (trackMode && trackMode.startsWith('track_')) {
    const idx = Number(trackMode.slice(6));
    const found = effectiveTracks.find((t) => t.audioIndex === idx);
    if (found) selectedTracks = [found];
  } else if (trackMode === 'active_mix') {
    selectedTracks = effectiveTracks.filter((t) => t.active);
  } else {
    // 'voice_auto': prefer unmuted Mic / Discord / Voice / Chat tracks for highest accuracy
    const voiceRegex = /\b(mic|microphone|discord|voice|chat|comms|team)\b/i;
    const voiceTracks = effectiveTracks.filter((t) => t.active && voiceRegex.test(t.label || ''));
    selectedTracks = voiceTracks.length > 0 ? voiceTracks : effectiveTracks.filter((t) => t.active);
  }

  if (selectedTracks.length === 0 && effectiveTracks.length > 0) {
    selectedTracks = [effectiveTracks[0]];
  }
  if (selectedTracks.length === 0) {
    throw new Error('This clip has no audio tracks to transcribe.');
  }

  const proxyInputs = selectedTracks
    .map((t) => {
      const p = (proxyResult.tracks || []).find((pt) => pt.audioIndex === t.audioIndex);
      return p && p.proxyPath && fs.existsSync(p.proxyPath) ? { ...t, proxyPath: p.proxyPath } : null;
    })
    .filter(Boolean);

  if (proxyInputs.length === 0) {
    throw new Error('Could not locate extracted audio tracks for transcription.');
  }

  const tmpOutPath = path.join(os.tmpdir(), `clipdeck_whisper_${mediaKey}_${Date.now()}.json`);
  const escapedModel = escapeFfmpegFilterPath(chosenModel.path);
  const escapedDest = escapeFfmpegFilterPath(tmpOutPath);

  const runWhisper = async (useGpu) => {
    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    for (const inp of proxyInputs) {
      args.push('-i', inp.proxyPath);
    }

    const filterParts = [];
    let monoInputLabel;
    if (proxyInputs.length === 1) {
      filterParts.push(`[0:a]aresample=16000,aformat=channel_layouts=mono[w_in]`);
      monoInputLabel = '[w_in]';
    } else {
      const labels = [];
      proxyInputs.forEach((inp, i) => {
        const gain = Math.max(0.25, Math.min(2, inp.volume || 1));
        filterParts.push(`[${i}:a]aresample=16000,aformat=channel_layouts=mono,volume=${gain.toFixed(2)}[wt${i}]`);
        labels.push(`[wt${i}]`);
      });
      filterParts.push(
        `${labels.join('')}amix=inputs=${proxyInputs.length}:duration=longest:dropout_transition=0:normalize=0[w_in]`
      );
      monoInputLabel = '[w_in]';
    }

    filterParts.push(
      `${monoInputLabel}whisper=model='${escapedModel}':language=${chosenModel.lang}:use_gpu=${useGpu ? 'true' : 'false'}:format=json:destination='${escapedDest}'[w_out]`
    );

    args.push('-filter_complex', filterParts.join(';'), '-map', '[w_out]', '-f', 'null', '-');
    return runProcess('ffmpeg', args);
  };

  if (onProgress) onProgress(35, `Transcribing with ${chosenModel.name}...`);
  try {
    let res = await runWhisper(true);
    if (res.code !== 0 || !fs.existsSync(tmpOutPath)) {
      if (onProgress) onProgress(45, 'Retrying transcription on CPU...');
      res = await runWhisper(false);
    }
    if (res.code !== 0) {
      throw new Error(`Whisper transcription failed: ${res.stderr.slice(-400).trim()}`);
    }

    const rawJson = fs.existsSync(tmpOutPath) ? await fsp.readFile(tmpOutPath, 'utf8') : '';
    const segments = parseWhisperJsonOutput(rawJson);
    const fullText = segments.map((s) => s.text).join(' ').trim();
    const trackSummary = selectedTracks.map((t) => t.label).join(' + ');

    const payload = {
      mediaKey,
      modelId: chosenModel.id,
      trackSummary,
      segments,
      fullText,
      updatedAt: Date.now(),
    };

    await fsp.mkdir(cacheDirs.transcripts, { recursive: true });
    await fsp.writeFile(
      path.join(cacheDirs.transcripts, `${mediaKey}.json`),
      JSON.stringify(payload, null, 2),
      'utf8'
    );
    if (onProgress) onProgress(100, 'Transcript ready');
    return payload;
  } finally {
    await fsp.unlink(tmpOutPath).catch(() => {});
  }
}

function formatSrtTimestamp(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(Math.min(999, ms)).padStart(3, '0')}`;
}

async function exportTranscriptSrt({ segments, outputDir, baseName }) {
  const outPath = await getUniqueOutputPath(outputDir, `${baseName}_Transcript`, '.srt');
  const blocks = (segments || []).map((seg, i) => {
    return `${i + 1}\n${formatSrtTimestamp(seg.start)} --> ${formatSrtTimestamp(seg.end)}\n${seg.text}\n`;
  });
  await fsp.writeFile(outPath, blocks.join('\n'), 'utf8');
  return outPath;
}

module.exports = {
  computeClipId,
  computeMediaKey,
  checkCapabilities,
  probeClip,
  ThumbnailQueue,
  hasCachedProxies,
  extractAudioProxies,
  AudioPrecacheQueue,
  computeKeptSegments,
  getEffectiveAudioTracks,
  exportClip,
  cancelExport,
  WHISPER_MODELS,
  listWhisperModels,
  downloadWhisperModel,
  transcribeClip,
  exportTranscriptSrt,
};
