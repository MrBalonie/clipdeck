(() => {
  'use strict';

  const AUDIO_TRACK_PRESETS = {
    standard: {
      names: ['Track 1', 'Track 2', 'Track 3', 'Track 4', 'Track 5', 'Track 6'],
      muted: [false, false, false, false, false, false],
    },
    shadowplay: {
      names: [
        'Track 1: System / Game',
        'Track 2: Microphone',
        'Track 3',
        'Track 4',
        'Track 5',
        'Track 6',
      ],
      muted: [false, false, false, false, false, false],
    },
    obs4: {
      names: [
        'Track 1: Game',
        'Track 2: Mic',
        'Track 3: Discord / Chat',
        'Track 4: Music',
        'Track 5',
        'Track 6',
      ],
      muted: [false, false, false, false, false, false],
    },
    obs6vod: {
      names: [
        'Track 1: Full Mix (OBS)',
        'Track 2: Desktop / Game',
        'Track 3: Mic',
        'Track 4: Discord',
        'Track 5: Music',
        'Track 6: Aux / Unused',
      ],
      muted: [true, false, false, false, false, true],
    },
  };

  const DEFAULT_TRACK_NAMES = AUDIO_TRACK_PRESETS.standard.names;
  const DEFAULT_TRACK_MUTED = AUDIO_TRACK_PRESETS.standard.muted;

  const TRACK_COLORS = [
    '#38bdf8', // Game
    '#a78bfa', // Mic
    '#34d399', // Chat
    '#fbbf24', // Music
    '#f472b6',
    '#fb923c',
    '#60a5fa',
    '#c084fc',
  ];

  const MARKER_META = {
    kill: {
      label: 'Kill',
      color: '#ef4444',
      svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>',
    },
    clutch: {
      label: 'Clutch',
      color: '#f59e0b',
      svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    },
    goal: {
      label: 'Goal',
      color: '#22c55e',
      svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    },
    funny: {
      label: 'Funny',
      color: '#a855f7',
      svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2.5 4 2.5 4-2.5 4-2.5"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>',
    },
    fail: {
      label: 'Fail',
      color: '#64748b',
      svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
    },
    note: {
      label: 'Note',
      color: '#38bdf8',
      svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    },
  };

  // Global App State
  const state = {
    config: null,
    capabilities: null,
    clips: [],
    subfolders: [],
    games: [],
    folderMissing: false,
    missingFolders: [],
    draftClipsFolders: [],

    // Gallery filters & bulk game tagging
    searchQuery: '',
    selectedSubfolder: 'ALL',
    editedFilter: 'all', // 'all' | 'edited'
    sortBy: 'newest',
    bulkSelectMode: false,
    bulkSelectedIds: new Set(),

    // Editor state
    activeClip: null,
    activeProbe: null,
    editState: null, // { title, game, tags, trimStart, trimEnd, cutSegments, markers, mixer }
    activeMarkerId: null,
    activeTranscript: null, // { segments, fullText, modelId, trackSummary }
    whisperInfo: null,
    activeSidebarTab: 'mixer',
    waveforms: null, // array of peak arrays per track
    proxiesReady: false,
    loopKept: true,
    saveTimer: null,

    // Export state
    selectedExportMode: 'full_mixed',
    selectedSharePreset: 'discord_10',
    activeExportJobId: null,
    lastExport: null, // { outputPath, fileSize, mode, encoderUsed }
  };

  // DOM References
  const $ = (id) => document.getElementById(id);

  const els = {
    breadcrumb: $('titlebar-breadcrumb'),
    breadcrumbText: $('breadcrumb-text'),
    statusPill: $('titlebar-status-pill'),
    statusText: $('titlebar-status-text'),

    galleryView: $('gallery-view'),
    gallerySearch: $('gallery-search'),
    gallerySearchClear: $('gallery-search-clear'),
    filterEditedGroup: $('filter-edited-group'),
    gallerySort: $('gallery-sort'),
    galleryCount: $('gallery-count'),
    subfolderPills: $('subfolder-pills'),
    bulkSelectToggle: $('btn-bulk-select-toggle'),
    bulkBar: $('bulk-action-bar'),
    bulkSelectedCount: $('bulk-selected-count'),
    bulkGameInput: $('bulk-game-input'),
    gamesDatalist: $('games-datalist'),
    ffmpegMissingBanner: $('ffmpeg-missing-banner'),
    galleryGrid: $('gallery-grid'),
    galleryEmpty: $('gallery-empty'),
    emptyTitle: $('empty-title'),
    emptyDesc: $('empty-desc'),
    emptyActionBtn: $('empty-action-btn'),

    editorView: $('editor-view'),
    editorTitleInput: $('editor-title-input'),
    editorGameInput: $('editor-game-input'),
    editorTagsInput: $('editor-tags-input'),
    saveIndicator: $('save-indicator'),
    videoViewport: $('video-viewport'),
    video: $('editor-video'),
    proxyBanner: $('proxy-banner'),
    proxyBannerText: $('proxy-banner-text'),
    proxyBarFill: $('proxy-bar-fill'),
    clipMetaOverlay: $('clip-meta-overlay'),

    btnPlayToggle: $('btn-play-toggle'),
    iconPlay: $('icon-play'),
    iconPause: $('icon-pause'),
    tcCurrent: $('tc-current'),
    tcTotal: $('tc-total'),
    tcKept: $('tc-kept'),
    btnLoopToggle: $('btn-loop-toggle'),
    playbackRate: $('playback-rate'),

    mixerSubtitle: $('mixer-subtitle'),
    mixerTracksList: $('mixer-tracks-list'),
    sidebarTabMixer: $('sidebar-tab-mixer'),
    sidebarTabTranscript: $('sidebar-tab-transcript'),
    transcriptUnsupported: $('transcript-unsupported'),
    transcriptModelSetup: $('transcript-model-setup'),
    transcriptModelSelect: $('transcript-model-select'),
    btnDownloadWhisper: $('btn-download-whisper'),
    whisperDlProgress: $('whisper-dl-progress'),
    whisperDlText: $('whisper-dl-text'),
    whisperDlFill: $('whisper-dl-fill'),
    transcriptControls: $('transcript-controls'),
    transcriptTrackMode: $('transcript-track-mode'),
    btnRunTranscript: $('btn-run-transcript'),
    transcriptRunProgress: $('transcript-run-progress'),
    transcriptRunText: $('transcript-run-text'),
    transcriptRunFill: $('transcript-run-fill'),
    transcriptSegmentsList: $('transcript-segments-list'),
    transcriptFooter: $('transcript-footer'),

    timelineRuler: $('timeline-ruler'),
    timelineMarkersLane: $('timeline-markers-lane'),
    markerPopover: $('marker-popover'),
    mpTypeSelect: $('mp-type-select'),
    mpLabelInput: $('mp-label-input'),
    timelineTrack: $('timeline-track'),
    waveformCanvas: $('waveform-canvas'),
    shadeLeft: $('shade-left'),
    shadeRight: $('shade-right'),
    keptBracket: $('kept-bracket'),
    cutSegmentsLayer: $('cut-segments-layer'),
    handleIn: $('handle-in'),
    handleOut: $('handle-out'),
    playhead: $('playhead'),
    timelineTooltip: $('timeline-tooltip'),

    shareBar: $('share-bar'),
    exportProgressStrip: $('export-progress-strip'),
    expProgLabel: $('exp-prog-label'),
    expProgPct: $('exp-prog-pct'),
    expProgFill: $('exp-prog-fill'),
    readyShareStrip: $('ready-share-strip'),
    dragSharePill: $('drag-share-pill'),
    shareFileName: $('share-file-name'),
    shareFileStats: $('share-file-stats'),

    settingsModal: $('settings-modal'),
    settingsModalTitle: $('settings-modal-title'),
    cfgFoldersList: $('cfg-folders-list'),
    cfgExportFolder: $('cfg-export-folder'),
    cfgTrackPreset: $('cfg-track-preset'),
    cfgPrecacheAudio: $('cfg-precache-audio'),
    cfgMinimizeTray: $('cfg-minimize-tray'),
    cfgAutoTagGame: $('cfg-autotag-game'),
    btnPrevClip: $('btn-prev-clip'),
    btnNextClip: $('btn-next-clip'),
    cfgTrackInputs: [
      $('cfg-track-0'),
      $('cfg-track-1'),
      $('cfg-track-2'),
      $('cfg-track-3'),
      $('cfg-track-4'),
      $('cfg-track-5'),
    ],
    cfgTrackMuteBtns: [
      $('cfg-mute-0'),
      $('cfg-mute-1'),
      $('cfg-mute-2'),
      $('cfg-mute-3'),
      $('cfg-mute-4'),
      $('cfg-mute-5'),
    ],
    cacheSizeBadge: $('cache-size-badge'),
    cachePathText: $('cache-path-text'),
    capFfmpegPill: $('cap-ffmpeg-pill'),
    capNvencPill: $('cap-nvenc-pill'),

    exportModal: $('export-modal'),
    exportSummaryLine: $('export-summary-line'),
    exportModeList: $('export-mode-list'),
    exportEncoderBadge: $('export-encoder-badge'),
    sharePresetRow: $('share-preset-row'),
    shareBitrateHint: $('share-bitrate-hint'),
    exportFilenameInput: $('export-filename-input'),
    exportDestHint: $('export-dest-hint'),

    toastStack: $('toast-stack'),
  };

  // Utilities
  function formatTimecode(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const mins = Math.floor(sec / 60);
    const rem = sec - mins * 60;
    const whole = Math.floor(rem);
    const hundredths = Math.floor((rem - whole) * 100);
    return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
  }

  function formatDurationShort(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '--:--';
    const total = Math.round(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, idx);
    return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
  }

  function formatDateShort(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function showToast(message, type = 'info') {
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    els.toastStack.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.2s';
      setTimeout(() => div.remove(), 220);
    }, 3200);
  }

  function computeKeptSegments() {
    if (!state.activeProbe || !state.editState) return [];
    const dur = Math.max(0, state.activeProbe.duration || 0);
    if (dur <= 0) return [];
    const start = Math.max(0, Math.min(dur, state.editState.trimStart || 0));
    const end = Math.max(start, Math.min(dur, state.editState.trimEnd || dur));

    const cuts = (state.editState.cutSegments || [])
      .filter((c) => c && c.enabled !== false)
      .map((c) => ({
        start: Math.max(start, Math.min(end, c.start)),
        end: Math.max(start, Math.min(end, c.end)),
      }))
      .filter((c) => c.end - c.start >= 0.08)
      .sort((a, b) => a.start - b.start);

    const merged = [];
    for (const c of cuts) {
      const last = merged[merged.length - 1];
      if (last && c.start <= last.end + 0.02) {
        last.end = Math.max(last.end, c.end);
      } else {
        merged.push({ ...c });
      }
    }

    const kept = [];
    let cursor = start;
    for (const c of merged) {
      if (c.start - cursor >= 0.05) kept.push({ start: cursor, end: c.start });
      cursor = Math.max(cursor, c.end);
    }
    if (end - cursor >= 0.05) kept.push({ start: cursor, end });
    return kept.length > 0 ? kept : [{ start, end }];
  }

  function getKeptDuration() {
    return computeKeptSegments().reduce((sum, s) => sum + (s.end - s.start), 0);
  }

  // =========================================================================
  // LIVE MULTI-TRACK WEB AUDIO API MIXER ENGINE (Tight <= 60ms A/V Sync)
  // =========================================================================
  class MultiTrackAudioEngine {
    constructor() {
      this.ctx = null;
      this.nodes = []; // { audioIndex, audioEl, source, gainNode, analyser, dataArray, lastSnapMs }
      this.ready = false;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    dispose() {
      for (const n of this.nodes) {
        try {
          n.audioEl.pause();
          n.audioEl.removeAttribute('src');
          n.audioEl.load();
          n.source.disconnect();
          n.gainNode.disconnect();
          n.analyser.disconnect();
        } catch (_) {}
      }
      this.nodes = [];
      this.ready = false;
    }

    loadTracks(tracks, videoEl, mixerConfig) {
      this.dispose();
      if (!tracks || tracks.length === 0) {
        this.ready = true;
        return;
      }
      this.ensureContext();

      for (const t of tracks) {
        const audioEl = new Audio();
        audioEl.crossOrigin = 'anonymous';
        audioEl.preload = 'auto';
        audioEl.src = t.proxyUrl;
        audioEl.playbackRate = videoEl.playbackRate || 1;

        const source = this.ctx.createMediaElementSource(audioEl);
        const gainNode = this.ctx.createGain();
        const analyser = this.ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;

        source.connect(gainNode);
        gainNode.connect(analyser);
        analyser.connect(this.ctx.destination);

        this.nodes.push({
          audioIndex: t.audioIndex,
          audioEl,
          source,
          gainNode,
          analyser,
          dataArray: new Uint8Array(analyser.fftSize),
          lastSnapMs: 0,
        });
      }

      this.ready = true;
      // Mute <video> so all audio strictly comes from Web Audio API mixer!
      videoEl.muted = true;
      this.applyMixerState(mixerConfig);
      this.syncTime(videoEl.currentTime, true);
      if (!videoEl.paused) {
        this.playAll(videoEl.currentTime, videoEl.playbackRate);
      }
    }

    applyMixerState(mixerConfig) {
      if (!mixerConfig) return;
      const entries = Object.values(mixerConfig);
      const anySolo = entries.some((m) => m && m.solo);

      for (const n of this.nodes) {
        const cfg = mixerConfig[n.audioIndex] || { volume: 1, muted: false, solo: false };
        const active = anySolo ? Boolean(cfg.solo) : !cfg.muted;
        const vol = active ? Math.max(0, Math.min(2, Number(cfg.volume) || 0)) : 0;
        if (this.ctx) {
          n.gainNode.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.012);
        } else {
          n.gainNode.gain.value = vol;
        }
      }
    }

    async playAll(videoTime, rate = 1) {
      if (!this.ready || this.nodes.length === 0) return;
      this.ensureContext();
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }
      for (const n of this.nodes) {
        n.audioEl.playbackRate = rate;
        if (Math.abs(n.audioEl.currentTime - videoTime) > 0.04) {
          try {
            n.audioEl.currentTime = videoTime;
          } catch (_) {}
        }
        n.audioEl.play().catch(() => {});
      }
    }

    pauseAll(videoTime) {
      for (const n of this.nodes) {
        n.audioEl.pause();
        if (Number.isFinite(videoTime)) {
          try {
            n.audioEl.currentTime = videoTime;
          } catch (_) {}
        }
      }
    }

    setRate(rate) {
      for (const n of this.nodes) {
        n.audioEl.playbackRate = rate;
      }
    }

    syncTime(videoTime, force = false) {
      const now = performance.now();
      for (const n of this.nodes) {
        if (n.audioEl.readyState < 1) continue;
        const drift = Math.abs(n.audioEl.currentTime - videoTime);
        if (force || (drift > 0.06 && now - n.lastSnapMs > 180)) {
          try {
            n.audioEl.currentTime = Math.max(0, videoTime);
            n.lastSnapMs = now;
          } catch (_) {}
        }
      }
    }

    updateMeters(isPlaying) {
      for (const n of this.nodes) {
        const meterEl = document.getElementById(`track-meter-${n.audioIndex}`);
        if (!meterEl) continue;
        if (!isPlaying || !this.ready) {
          meterEl.style.width = '0%';
          continue;
        }
        n.analyser.getByteTimeDomainData(n.dataArray);
        let sum = 0;
        for (let i = 0; i < n.dataArray.length; i++) {
          const v = (n.dataArray[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / n.dataArray.length);
        const pct = Math.min(100, Math.round(rms * 240));
        meterEl.style.width = `${pct}%`;
      }
    }
  }

  const audioEngine = new MultiTrackAudioEngine();

  // =========================================================================
  // GALLERY VIEW, LAZY THUMBNAILS & ON-SCREEN AUDIO PRE-CACHING
  // =========================================================================
  const visibleClipIds = new Set();
  let precacheTimer = null;

  function scheduleVisiblePrecache() {
    if (precacheTimer) clearTimeout(precacheTimer);
    precacheTimer = setTimeout(() => {
      precacheTimer = null;
      if (state.activeClip) return; // Editor handles its own neighbor precaching
      if (state.config && state.config.precacheVisibleAudio === false) return;

      // Preserve exact visual grid order for on-screen clips
      const ordered = [];
      els.galleryGrid.querySelectorAll('.clip-card').forEach((card) => {
        const id = card.dataset.clipId;
        if (id && visibleClipIds.has(id)) {
          const c = state.clips.find((x) => x.clipId === id);
          if (c && !c.audioCached) ordered.push(id);
        }
      });
      window.clipdeck.library.precacheVisible(ordered.slice(0, 12));
    }, 320);
  }

  function precacheAdjacentEditorClips() {
    if (!state.activeClip) return;
    if (state.config && state.config.precacheVisibleAudio === false) return;
    const list = getFilteredClips();
    const idx = list.findIndex((c) => c.clipId === state.activeClip.clipId);
    if (idx < 0) return;

    const upcoming = [];
    for (const offset of [1, 2, -1]) {
      const target = list[idx + offset];
      if (target && !target.audioCached) {
        upcoming.push(target.clipId);
      }
    }
    if (upcoming.length > 0) {
      window.clipdeck.library.precacheVisible(upcoming);
    }
  }

  function updateEditorClipNavButtons() {
    if (!state.activeClip) return;
    const list = getFilteredClips();
    const idx = list.findIndex((c) => c.clipId === state.activeClip.clipId);
    els.btnPrevClip.disabled = idx <= 0;
    els.btnNextClip.disabled = idx < 0 || idx >= list.length - 1;
  }

  function openAdjacentClip(delta) {
    if (!state.activeClip) return;
    const list = getFilteredClips();
    const idx = list.findIndex((c) => c.clipId === state.activeClip.clipId);
    const target = list[idx + delta];
    if (target) {
      openEditor(target.clipId);
    }
  }

  function updateTitlebarStatus(precacheStatus) {
    if (precacheStatus && precacheStatus.pending > 0) {
      els.statusPill.classList.remove('hidden');
      els.statusPill.classList.add('warming');
      els.statusText.textContent = `Pre-caching audio (${precacheStatus.pending} left)`;
      return;
    }
    els.statusPill.classList.remove('warming');
    if (state.capabilities && state.capabilities.preferredHwEncoder) {
      els.statusPill.classList.remove('hidden');
      els.statusText.textContent = `${state.capabilities.preferredHwLabel} Ready`;
    } else if (state.capabilities && state.capabilities.ffmpeg) {
      els.statusPill.classList.remove('hidden');
      els.statusText.textContent = 'FFmpeg Ready';
    } else {
      els.statusPill.classList.add('hidden');
    }
  }

  function updateCapabilityUI() {
    const caps = state.capabilities;
    const missing = !caps || !caps.ffmpeg || !caps.ffprobe;
    els.ffmpegMissingBanner.classList.toggle('hidden', !missing);

    if (caps) {
      els.capFfmpegPill.textContent =
        caps.ffmpeg && caps.ffprobe
          ? 'FFmpeg & FFprobe: Ready'
          : 'FFmpeg / FFprobe: Missing';
      els.capFfmpegPill.className = `cap-pill ${caps.ffmpeg && caps.ffprobe ? 'ok' : 'warn'}`;

      const hasHw = Boolean(caps.preferredHwEncoder);
      els.capNvencPill.textContent = hasHw
        ? `GPU Encoder: ${caps.preferredHwLabel}`
        : 'Encoder: CPU (libx264)';
      els.capNvencPill.className = `cap-pill ${hasHw ? 'ok' : 'warn'}`;
    }
    updateTitlebarStatus(null);
  }

  const thumbObserver = new IntersectionObserver(
    (entries) => {
      let visibilityChanged = false;
      for (const entry of entries) {
        const card = entry.target;
        const clipId = card.dataset.clipId;
        if (!clipId) continue;

        if (entry.isIntersecting) {
          if (!visibleClipIds.has(clipId)) {
            visibleClipIds.add(clipId);
            visibilityChanged = true;
          }
          if (card.dataset.thumbRequested !== '1') {
            const c = state.clips.find((x) => x.clipId === clipId);
            if (c && (!c.thumbUrl || c.duration === null)) {
              card.dataset.thumbRequested = '1';
              window.clipdeck.library.requestThumbnail(clipId, true).then((res) => {
                if (res && res.thumbUrl) {
                  updateCardMetadataInDom(res);
                }
              });
            }
          }
        } else {
          if (visibleClipIds.delete(clipId)) {
            visibilityChanged = true;
          }
        }
      }
      if (visibilityChanged) {
        scheduleVisiblePrecache();
      }
    },
    { rootMargin: '140px 0px' }
  );

  function getClipCategoryLabel(clip) {
    return (clip && clip.game && clip.game.trim()) || (clip && clip.subfolder) || 'Root';
  }

  function refreshGamesDatalist() {
    const names = new Set();
    for (const c of state.clips) {
      if (c.game && c.game.trim()) names.add(c.game.trim());
    }
    els.gamesDatalist.innerHTML = '';
    Array.from(names)
      .sort((a, b) => a.localeCompare(b))
      .forEach((g) => {
        const opt = document.createElement('option');
        opt.value = g;
        els.gamesDatalist.appendChild(opt);
      });
  }

  function getFilteredClips() {
    const q = state.searchQuery.trim().toLowerCase();
    let list = state.clips.filter((c) => {
      if (state.selectedSubfolder !== 'ALL' && getClipCategoryLabel(c) !== state.selectedSubfolder) {
        return false;
      }
      if (state.editedFilter === 'edited' && !c.edited) {
        return false;
      }
      if (q) {
        const markerHay = (c.markers || [])
          .map((m) => `${m.type || ''} ${m.label || ''}`)
          .join(' ');
        const hay = `${c.title} ${c.fileName} ${c.game || ''} ${(c.tags || []).join(' ')} ${c.subfolder} ${markerHay} ${c.transcriptText || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      switch (state.sortBy) {
        case 'oldest':
          return a.mtimeMs - b.mtimeMs;
        case 'longest':
          return (b.duration || 0) - (a.duration || 0);
        case 'shortest':
          return (a.duration || 0) - (b.duration || 0);
        case 'title':
          return (a.title || '').localeCompare(b.title || '');
        case 'newest':
        default:
          return b.mtimeMs - a.mtimeMs;
      }
    });

    return list;
  }

  function renderSubfolderPills() {
    els.subfolderPills.innerHTML = '';
    const catSet = new Set();
    for (const c of state.clips) {
      catSet.add(getClipCategoryLabel(c));
    }
    const categories = Array.from(catSet).sort((a, b) => a.localeCompare(b));
    if (categories.length === 0) return;

    if (state.selectedSubfolder !== 'ALL' && !catSet.has(state.selectedSubfolder)) {
      state.selectedSubfolder = 'ALL';
    }

    const allCats = ['ALL', ...categories];
    for (const sf of allCats) {
      const btn = document.createElement('button');
      btn.className = `folder-pill${state.selectedSubfolder === sf ? ' active' : ''}`;
      btn.textContent = sf === 'ALL' ? 'All Clips' : sf;
      btn.addEventListener('click', () => {
        state.selectedSubfolder = sf;
        renderSubfolderPills();
        renderGallery();
      });
      els.subfolderPills.appendChild(btn);
    }
    refreshGamesDatalist();
  }

  function updateBulkBarUI() {
    els.bulkSelectToggle.classList.toggle('active', state.bulkSelectMode);
    els.bulkBar.classList.toggle('hidden', !state.bulkSelectMode);
    els.bulkSelectedCount.textContent = `${state.bulkSelectedIds.size} selected`;
  }

  function createClipCardElement(clip) {
    const card = document.createElement('article');
    const isBulkSelected = state.bulkSelectMode && state.bulkSelectedIds.has(clip.clipId);
    card.className = `clip-card${isBulkSelected ? ' bulk-selected' : ''}`;
    card.dataset.clipId = clip.clipId;

    const resLabel = clip.height ? `${clip.height}p` : '';
    const tracksLabel =
      typeof clip.audioTrackCount === 'number'
        ? `${clip.audioCached ? '⚡ ' : ''}${clip.audioTrackCount} trk`
        : clip.audioCached
        ? '⚡ Ready'
        : '';
    const catLabel = getClipCategoryLabel(clip);
    const markerCount = Array.isArray(clip.markers) ? clip.markers.length : 0;

    card.innerHTML = `
      <div class="card-thumb-wrap">
        ${
          clip.thumbUrl
            ? `<img class="card-thumb" src="${clip.thumbUrl}" alt="" loading="lazy" />`
            : `<div class="card-thumb-placeholder">
                 <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                   <rect x="2" y="4" width="20" height="16" rx="3"/><polygon points="10 9 15 12 10 15" fill="currentColor" stroke="none"/>
                 </svg>
               </div>`
        }
        <div class="card-scrim"></div>
        ${state.bulkSelectMode ? `<div class="card-select-check">${isBulkSelected ? '✓' : ''}</div>` : ''}
        <div class="card-play-badge"><span>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 5 19 12 7 19 7 5"/></svg>
        </span></div>
        <div class="card-top-badges">
          <span class="game-pill">${escapeHtml(catLabel)}</span>
          ${!state.bulkSelectMode && clip.edited ? '<span class="edited-pill">Edited</span>' : ''}
        </div>
        <div class="card-bottom-badges">
          <div class="tech-badges">
            ${resLabel ? `<span class="mini-badge" data-role="res">${resLabel}</span>` : `<span class="mini-badge hidden" data-role="res"></span>`}
            ${tracksLabel ? `<span class="mini-badge${clip.audioCached ? ' audio-ready' : ''}" data-role="tracks" title="${clip.audioCached ? 'Audio pre-cached locally for instant playback' : ''}">${tracksLabel}</span>` : `<span class="mini-badge hidden" data-role="tracks"></span>`}
            ${markerCount > 0 ? `<span class="mini-badge mk-badge" title="${markerCount} timeline marker(s)">${markerCount} pin${markerCount > 1 ? 's' : ''}</span>` : ''}
            ${clip.hasTranscript ? `<span class="mini-badge cc-badge" title="Transcribed locally">CC</span>` : ''}
          </div>
          <span class="duration-badge" data-role="dur">${formatDurationShort(clip.duration)}</span>
        </div>
      </div>
      <div class="card-body">
        <div class="card-title-row">
          <div class="card-title" title="${escapeHtml(clip.title)}">${escapeHtml(clip.title)}</div>
          <button class="card-edit-btn" title="Rename clip title (non-destructive)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
          </button>
        </div>
        <div class="card-meta-row">
          <span>${formatDateShort(clip.mtimeMs)}</span>
          <span>${formatBytes(clip.size)}</span>
        </div>
      </div>
    `;

    // Inline non-destructive rename on card
    const editBtn = card.querySelector('.card-edit-btn');
    const startRename = (e) => {
      e.stopPropagation();
      const titleRow = card.querySelector('.card-title-row');
      const titleEl = card.querySelector('.card-title');
      if (!titleEl) return;

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'card-rename-input';
      input.value = clip.title;
      titleEl.replaceWith(input);
      editBtn.classList.add('hidden');
      input.focus();
      input.select();

      let committed = false;
      const commit = async () => {
        if (committed) return;
        committed = true;
        const newTitle = input.value.trim() || clip.baseName;
        clip.title = newTitle;
        try {
          const saved = await window.clipdeck.clip.rename(clip.clipId, newTitle);
          clip.title = saved.title;
          clip.edited = saved.edited;
        } catch (_) {}
        renderGallery();
      };

      input.addEventListener('click', (ev) => ev.stopPropagation());
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commit();
        } else if (ev.key === 'Escape') {
          renderGallery();
        }
      });
      input.addEventListener('blur', commit);
    };

    editBtn.addEventListener('click', startRename);
    card.querySelector('.card-title').addEventListener('dblclick', startRename);

    card.addEventListener('click', () => {
      if (state.bulkSelectMode) {
        if (state.bulkSelectedIds.has(clip.clipId)) {
          state.bulkSelectedIds.delete(clip.clipId);
        } else {
          state.bulkSelectedIds.add(clip.clipId);
        }
        card.classList.toggle('bulk-selected', state.bulkSelectedIds.has(clip.clipId));
        const chk = card.querySelector('.card-select-check');
        if (chk) chk.textContent = state.bulkSelectedIds.has(clip.clipId) ? '✓' : '';
        updateBulkBarUI();
        return;
      }
      openEditor(clip.clipId);
    });

    thumbObserver.observe(card);

    return card;
  }

  function updateCardMetadataInDom(info) {
    const clip = state.clips.find((c) => c.clipId === info.clipId);
    if (clip) {
      if (info.thumbUrl) clip.thumbUrl = info.thumbUrl;
      if (info.duration !== null && info.duration !== undefined) clip.duration = info.duration;
      if (info.width) clip.width = info.width;
      if (info.height) clip.height = info.height;
      if (info.audioTrackCount !== null && info.audioTrackCount !== undefined) {
        clip.audioTrackCount = info.audioTrackCount;
      }
      if (info.audioCached) clip.audioCached = true;
    }

    const card = els.galleryGrid.querySelector(`.clip-card[data-clip-id="${info.clipId}"]`);
    if (!card) return;

    if (info.thumbUrl) {
      const placeholder = card.querySelector('.card-thumb-placeholder');
      if (placeholder) {
        const img = document.createElement('img');
        img.className = 'card-thumb';
        img.src = info.thumbUrl;
        img.alt = '';
        placeholder.replaceWith(img);
      }
    }
    if (info.duration !== null && info.duration !== undefined) {
      const durEl = card.querySelector('[data-role="dur"]');
      if (durEl) durEl.textContent = formatDurationShort(info.duration);
    }
    if (info.height) {
      const resEl = card.querySelector('[data-role="res"]');
      if (resEl) {
        resEl.textContent = `${info.height}p`;
        resEl.classList.remove('hidden');
      }
    }
    const isCached = Boolean((clip && clip.audioCached) || info.audioCached);
    const trkCount =
      typeof info.audioTrackCount === 'number'
        ? info.audioTrackCount
        : clip && typeof clip.audioTrackCount === 'number'
        ? clip.audioTrackCount
        : null;
    if (trkCount !== null || isCached) {
      const trkEl = card.querySelector('[data-role="tracks"]');
      if (trkEl) {
        trkEl.textContent =
          trkCount !== null ? `${isCached ? '⚡ ' : ''}${trkCount} trk` : '⚡ Ready';
        trkEl.classList.toggle('audio-ready', isCached);
        if (isCached) trkEl.title = 'Audio pre-cached locally for instant playback';
        trkEl.classList.remove('hidden');
      }
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderGallery() {
    thumbObserver.disconnect();
    visibleClipIds.clear();
    els.galleryGrid.innerHTML = '';

    const configuredFolders =
      (state.config && Array.isArray(state.config.clipsFolders) && state.config.clipsFolders.length > 0)
        ? state.config.clipsFolders
        : state.config && state.config.clipsFolder
        ? [state.config.clipsFolder]
        : [];
    const hasFolder = configuredFolders.length > 0;
    const filtered = getFilteredClips();
    els.galleryCount.textContent = `${filtered.length} clip${filtered.length === 1 ? '' : 's'}`;

    if (!hasFolder) {
      els.galleryEmpty.classList.remove('hidden');
      els.emptyTitle.textContent = 'Welcome to ClipDeck';
      els.emptyDesc.textContent =
        'Choose one or more local or network clips folders (OBS, ShadowPlay, AMD ReLive, Xbox Game Bar, or a NAS share) to browse, trim, and mix audio tracks without ever modifying your originals.';
      els.emptyActionBtn.textContent = 'Choose Source Clips Folder';
      els.emptyActionBtn.onclick = () => openSettingsModal(true);
      return;
    }

    if (state.folderMissing) {
      els.galleryEmpty.classList.remove('hidden');
      els.emptyTitle.textContent = 'Source Folder Unavailable';
      els.emptyDesc.textContent = `Could not access configured folder(s): ${configuredFolders.join(', ')}. If a network drive/NAS share is offline, reconnect and rescan.`;
      els.emptyActionBtn.textContent = 'Rescan Library';
      els.emptyActionBtn.onclick = () => loadLibrary();
      return;
    }

    if (filtered.length === 0) {
      els.galleryEmpty.classList.remove('hidden');
      els.emptyTitle.textContent = state.clips.length === 0 ? 'No Clips Found' : 'No Matching Clips';
      els.emptyDesc.textContent =
        state.clips.length === 0
          ? `No .mp4, .mkv, or .mov files found inside your configured scan folder(s).`
          : 'Try clearing your search or switching folder filters.';
      els.emptyActionBtn.textContent = state.clips.length === 0 ? 'Open Settings' : 'Reset Filters';
      els.emptyActionBtn.onclick = () => {
        if (state.clips.length === 0) {
          openSettingsModal(false);
        } else {
          state.searchQuery = '';
          state.selectedSubfolder = 'ALL';
          state.editedFilter = 'all';
          els.gallerySearch.value = '';
          els.gallerySearchClear.classList.add('hidden');
          updateEditedButtons();
          renderSubfolderPills();
          renderGallery();
        }
      };
      return;
    }

    els.galleryEmpty.classList.add('hidden');
    const frag = document.createDocumentFragment();
    for (const clip of filtered) {
      frag.appendChild(createClipCardElement(clip));
    }
    els.galleryGrid.appendChild(frag);
  }

  async function loadLibrary() {
    const res = await window.clipdeck.library.scan();
    state.clips = res.clips || [];
    state.subfolders = res.subfolders || [];
    state.games = res.games || [];
    state.folderMissing = Boolean(res.folderMissing);
    state.missingFolders = res.missingFolders || [];
    renderSubfolderPills();
    renderGallery();
    if (!state.folderMissing && state.missingFolders.length > 0) {
      showToast(`Skipped unreachable folder: ${state.missingFolders.join(', ')}`, 'error');
    }
  }

  // =========================================================================
  // NON-DESTRUCTIVE QUICK-CUT EDITOR & TIMELINE
  // =========================================================================
  function buildDefaultEditState(clip, probe, savedEdit, defaultTrackNames, defaultTrackMuted) {
    const dur = probe.duration || 0;
    const mixer = {};
    const savedMixer = (savedEdit && savedEdit.mixer) || {};
    const audioTracks = probe.audioTracks || [];
    const isSingleTrack = audioTracks.length <= 1;

    for (const t of audioTracks) {
      const existing = savedMixer[t.audioIndex] || savedMixer[String(t.audioIndex)] || null;
      const defaultName =
        (defaultTrackNames && defaultTrackNames[t.audioIndex]) ||
        t.embeddedName ||
        `Track ${t.audioIndex + 1}`;
      const defaultMuted =
        !isSingleTrack &&
        Array.isArray(defaultTrackMuted) &&
        Boolean(defaultTrackMuted[t.audioIndex]);

      mixer[t.audioIndex] = {
        volume: existing && typeof existing.volume === 'number' ? existing.volume : 1,
        muted: existing ? Boolean(existing.muted) : defaultMuted,
        solo: existing ? Boolean(existing.solo) : false,
        label: (existing && existing.label) || defaultName,
      };
    }

    return {
      title: (savedEdit && savedEdit.title) || clip.title || clip.baseName,
      game: (savedEdit && savedEdit.game) || clip.game || '',
      tags: (savedEdit && Array.isArray(savedEdit.tags) ? savedEdit.tags : []),
      trimStart:
        savedEdit && typeof savedEdit.trimStart === 'number'
          ? Math.max(0, Math.min(dur, savedEdit.trimStart))
          : 0,
      trimEnd:
        savedEdit && typeof savedEdit.trimEnd === 'number' && savedEdit.trimEnd > 0
          ? Math.max(0.05, Math.min(dur, savedEdit.trimEnd))
          : dur,
      cutSegments:
        savedEdit && Array.isArray(savedEdit.cutSegments)
          ? savedEdit.cutSegments.map((c, idx) => ({
              id: c.id || `cut_${idx}_${Date.now()}`,
              start: Number(c.start) || 0,
              end: Number(c.end) || 0,
              enabled: c.enabled !== false,
            }))
          : [],
      markers:
        savedEdit && Array.isArray(savedEdit.markers)
          ? savedEdit.markers.map((m, idx) => ({
              id: m.id || `m_${idx}_${Date.now()}`,
              time: Math.max(0, Math.min(dur, Number(m.time) || 0)),
              type: MARKER_META[m.type] ? m.type : 'note',
              label: String(m.label || ''),
            }))
          : [],
      mixer,
    };
  }

  async function openEditor(clipId) {
    closeEditorMedia();
    try {
      const data = await window.clipdeck.clip.open(clipId);
      state.activeClip = data.clip;
      state.activeProbe = data.probe;
      state.activeTranscript = data.transcript || null;
      state.activeMarkerId = null;
      closeMarkerPopover();
      state.waveforms = null;
      state.proxiesReady = false;
      state.editState = buildDefaultEditState(
        data.clip,
        data.probe,
        data.edit,
        data.defaultTrackNames,
        data.defaultTrackMuted
      );

      // Switch views
      els.galleryView.classList.add('hidden');
      els.editorView.classList.remove('hidden');
      els.breadcrumb.classList.remove('hidden');
      els.breadcrumbText.textContent = state.editState.title;

      // Populate editor header
      els.editorTitleInput.value = state.editState.title;
      els.editorGameInput.value = state.editState.game || '';
      els.editorTagsInput.value = (state.editState.tags || []).join(', ');
      setSaveStatus('saved');

      // Video source via custom Range-streaming protocol
      els.video.muted = true;
      els.video.playbackRate = Number(els.playbackRate.value) || 1;
      els.video.src = data.clip.sourceUrl;
      els.video.currentTime = state.editState.trimStart || 0;

      const metaParts = [];
      if (data.probe.width && data.probe.height) metaParts.push(`${data.probe.width}x${data.probe.height}`);
      if (data.probe.fps) metaParts.push(`${Math.round(data.probe.fps)}fps`);
      if (data.probe.videoCodec) metaParts.push(data.probe.videoCodec.toUpperCase());
      metaParts.push(`${(data.probe.audioTracks || []).length} Audio Tracks`);
      els.clipMetaOverlay.textContent = metaParts.join('  •  ');

      els.tcTotal.textContent = formatTimecode(data.probe.duration || 0);
      els.tcCurrent.textContent = formatTimecode(state.editState.trimStart || 0);

      // Show proxy extraction indicator only if not already pre-cached on local NVMe
      if ((data.probe.audioTracks || []).length > 0) {
        if (data.alreadyCached) {
          els.proxyBanner.classList.add('hidden');
          els.mixerSubtitle.textContent = `Loading ${data.probe.audioTracks.length} cached tracks...`;
        } else {
          els.proxyBanner.classList.remove('hidden');
          els.proxyBannerText.textContent = `Extracting ${data.probe.audioTracks.length} isolated audio track(s)...`;
          els.proxyBarFill.style.width = '8%';
          els.mixerSubtitle.textContent = `Extracting ${data.probe.audioTracks.length} tracks...`;
        }
      } else {
        els.proxyBanner.classList.add('hidden');
        els.mixerSubtitle.textContent = 'No audio tracks detected';
      }

      updateEditorClipNavButtons();
      renderMixerPanel();
      populateTranscriptTrackSelect();
      renderTranscriptPanel();
      renderTimelineRuler();
      updateTimelineUI();
      drawWaveform();
      updatePlayIcon();
    } catch (err) {
      showToast(`Failed to open clip: ${err.message}`, 'error');
    }
  }

  function closeEditorMedia() {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
      saveActiveEditNow(true);
    }
    els.video.pause();
    els.video.removeAttribute('src');
    els.video.load();
    audioEngine.dispose();
    state.activeClip = null;
    state.activeProbe = null;
    state.editState = null;
    state.activeTranscript = null;
    state.activeMarkerId = null;
    closeMarkerPopover();
    state.waveforms = null;
    state.proxiesReady = false;
  }

  function backToGallery() {
    closeEditorMedia();
    els.editorView.classList.add('hidden');
    els.galleryView.classList.remove('hidden');
    els.breadcrumb.classList.add('hidden');
    renderSubfolderPills();
    renderGallery();
  }

  function setSaveStatus(status) {
    els.saveIndicator.className = `save-badge ${status}`;
    if (status === 'saving') els.saveIndicator.textContent = 'Saving...';
    else if (status === 'saved') els.saveIndicator.textContent = 'Saved';
    else els.saveIndicator.textContent = 'Unsaved';
  }

  function scheduleSaveEdit() {
    if (!state.activeClip || !state.editState) return;
    setSaveStatus('saving');
    if (state.saveTimer) clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      saveActiveEditNow(false);
    }, 450);
  }

  async function saveActiveEditNow(silent = false) {
    if (!state.activeClip || !state.editState) return;
    const clipId = state.activeClip.clipId;
    const payload = JSON.parse(JSON.stringify(state.editState));
    try {
      const res = await window.clipdeck.clip.saveEdit(clipId, payload);
      const libClip = state.clips.find((c) => c.clipId === clipId);
      if (libClip) {
        libClip.title = payload.title || libClip.baseName;
        libClip.game = payload.game || libClip.game || '';
        libClip.tags = payload.tags || [];
        libClip.markers = payload.markers || [];
        libClip.edited = res.edited;
      }
      if (!silent) setSaveStatus('saved');
    } catch (_) {}
  }

  // =========================================================================
  // LIVE MIXER PANEL
  // =========================================================================
  function renderMixerPanel() {
    els.mixerTracksList.innerHTML = '';
    const tracks = (state.activeProbe && state.activeProbe.audioTracks) || [];
    if (tracks.length === 0) {
      els.mixerTracksList.innerHTML = `<div style="color:var(--text-muted);padding:12px;font-size:12px;">This clip has no embedded audio streams.</div>`;
      return;
    }

    const mixer = state.editState.mixer;
    const anySolo = Object.values(mixer).some((m) => m && m.solo);

    tracks.forEach((t, i) => {
      const cfg = mixer[t.audioIndex];
      const color = TRACK_COLORS[i % TRACK_COLORS.length];
      const effectivelyMuted = anySolo ? !cfg.solo : cfg.muted;
      const pct = Math.round((cfg.volume || 0) * 100);

      const strip = document.createElement('div');
      strip.className = `track-strip${effectivelyMuted ? ' is-muted' : ''}${cfg.solo ? ' is-solo' : ''}`;
      strip.dataset.audioIndex = t.audioIndex;

      const embeddedHint =
        t.embeddedName && t.embeddedName !== cfg.label
          ? `<div class="track-hint">Stream #${t.audioIndex + 1} (${escapeHtml(t.embeddedName)}) &bull; ${t.channels}ch ${Math.round((t.sampleRate || 48000) / 1000)}kHz</div>`
          : `<div class="track-hint">Stream #${t.audioIndex + 1} &bull; ${t.channels}ch ${Math.round((t.sampleRate || 48000) / 1000)}kHz</div>`;

      strip.innerHTML = `
        <div class="track-top-row">
          <span class="track-color-dot" style="background:${color}"></span>
          <input type="text" class="track-label-input" value="${escapeHtml(cfg.label)}" title="Click to edit track label" />
          <div class="track-ms-btns">
            <button type="button" class="ms-btn mute${cfg.muted ? ' active' : ''}" title="Mute track">M</button>
            <button type="button" class="ms-btn solo${cfg.solo ? ' active' : ''}" title="Solo track">S</button>
          </div>
        </div>
        ${embeddedHint}
        <div class="track-slider-row">
          <input type="range" class="track-slider" min="0" max="200" step="1" value="${pct}" title="Volume 0% to 200% (double-click to reset to 100%)" />
          <span class="track-vol-readout${pct > 100 ? ' boosted' : ''}">${pct}%</span>
        </div>
        <div class="track-meter-wrap">
          <div id="track-meter-${t.audioIndex}" class="track-meter-fill"></div>
        </div>
      `;

      const labelInput = strip.querySelector('.track-label-input');
      const muteBtn = strip.querySelector('.ms-btn.mute');
      const soloBtn = strip.querySelector('.ms-btn.solo');
      const slider = strip.querySelector('.track-slider');
      const readout = strip.querySelector('.track-vol-readout');

      labelInput.addEventListener('input', () => {
        cfg.label = labelInput.value;
        scheduleSaveEdit();
      });

      muteBtn.addEventListener('click', () => {
        cfg.muted = !cfg.muted;
        if (cfg.muted) cfg.solo = false;
        audioEngine.applyMixerState(mixer);
        renderMixerPanel();
        drawWaveform();
        scheduleSaveEdit();
      });

      soloBtn.addEventListener('click', () => {
        cfg.solo = !cfg.solo;
        if (cfg.solo) cfg.muted = false;
        audioEngine.applyMixerState(mixer);
        renderMixerPanel();
        drawWaveform();
        scheduleSaveEdit();
      });

      slider.addEventListener('input', () => {
        const val = Number(slider.value);
        cfg.volume = val / 100;
        readout.textContent = `${val}%`;
        readout.classList.toggle('boosted', val > 100);
        audioEngine.applyMixerState(mixer);
        drawWaveform();
        scheduleSaveEdit();
      });

      slider.addEventListener('dblclick', () => {
        slider.value = '100';
        cfg.volume = 1;
        readout.textContent = '100%';
        readout.classList.remove('boosted');
        audioEngine.applyMixerState(mixer);
        drawWaveform();
        scheduleSaveEdit();
      });

      els.mixerTracksList.appendChild(strip);
    });
  }

  // =========================================================================
  // TIMELINE, WAVEFORM & NON-DESTRUCTIVE TRIM/MULTI-CUT INTERACTION
  // =========================================================================
  function renderTimelineRuler() {
    els.timelineRuler.innerHTML = '';
    const dur = (state.activeProbe && state.activeProbe.duration) || 0;
    if (dur <= 0) return;

    const tickCount = 8;
    for (let i = 0; i <= tickCount; i++) {
      const ratio = i / tickCount;
      const t = dur * ratio;
      const tick = document.createElement('span');
      tick.className = 'ruler-tick';
      tick.style.left = `${ratio * 100}%`;
      if (i === 0) tick.style.transform = 'translateX(0%)';
      else if (i === tickCount) tick.style.transform = 'translateX(-100%)';
      tick.textContent = formatDurationShort(t);
      els.timelineRuler.appendChild(tick);
    }
  }

  function drawWaveform() {
    const canvas = els.waveformCanvas;
    const rect = els.timelineTrack.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle center baseline
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (!state.waveforms || state.waveforms.length === 0) return;

    // Combine waveforms across active mixer tracks so volume/mute/solo changes reflect visually!
    const mixer = (state.editState && state.editState.mixer) || {};
    const anySolo = Object.values(mixer).some((m) => m && m.solo);
    const numBuckets = state.waveforms[0].length;
    const combined = new Array(numBuckets).fill(0);

    let activeTrackCount = 0;
    state.waveforms.forEach((peaks, idx) => {
      const cfg = mixer[idx] || { volume: 1, muted: false, solo: false };
      const isActive = anySolo ? Boolean(cfg.solo) : !cfg.muted;
      const gain = isActive ? Math.max(0, Math.min(2, cfg.volume)) : 0;
      if (gain > 0.001) activeTrackCount++;
      for (let b = 0; b < numBuckets; b++) {
        combined[b] = Math.max(combined[b], (peaks[b] || 0) * gain);
      }
    });

    const barGap = 1.5;
    const barWidth = Math.max(1.5, w / numBuckets - barGap);
    const stepX = w / numBuckets;

    for (let b = 0; b < numBuckets; b++) {
      const amp = Math.min(1.0, activeTrackCount > 0 ? combined[b] : 0.03);
      const barH = Math.max(3, amp * (h * 0.82));
      const x = b * stepX;
      const y = (h - barH) / 2;

      // Color highlight spikes cleanly
      if (amp > 0.72) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.92)';
      } else if (amp > 0.42) {
        ctx.fillStyle = 'rgba(99, 118, 255, 0.85)';
      } else {
        ctx.fillStyle = 'rgba(100, 122, 180, 0.58)';
      }
      ctx.fillRect(x, y, barWidth, barH);
    }
  }

  function updateTimelineUI() {
    if (!state.activeProbe || !state.editState) return;
    const dur = Math.max(0.01, state.activeProbe.duration || 0.01);
    const inPct = Math.max(0, Math.min(100, (state.editState.trimStart / dur) * 100));
    const outPct = Math.max(inPct, Math.min(100, (state.editState.trimEnd / dur) * 100));

    els.shadeLeft.style.width = `${inPct}%`;
    els.shadeRight.style.width = `${100 - outPct}%`;
    els.keptBracket.style.left = `${inPct}%`;
    els.keptBracket.style.width = `${Math.max(0, outPct - inPct)}%`;

    els.handleIn.style.left = `${inPct}%`;
    els.handleOut.style.left = `${outPct}%`;

    const playPct = Math.max(0, Math.min(100, ((els.video.currentTime || 0) / dur) * 100));
    els.playhead.style.left = `${playPct}%`;

    els.tcKept.textContent = formatTimecode(getKeptDuration());
    renderCutSegments();
    renderMarkersLane();
  }

  // =========================================================================
  // TIMELINE ICON MARKERS (Kill, Clutch, Goal, Funny, Fail, Note)
  // =========================================================================
  function closeMarkerPopover() {
    state.activeMarkerId = null;
    if (els.markerPopover) els.markerPopover.classList.add('hidden');
    if (els.timelineMarkersLane) {
      els.timelineMarkersLane.querySelectorAll('.tl-marker-pin.selected').forEach((p) => {
        p.classList.remove('selected');
      });
    }
  }

  function openMarkerPopover(marker) {
    if (!state.activeProbe || !marker) return;
    const dur = Math.max(0.01, state.activeProbe.duration || 0.01);
    const pct = Math.max(12, Math.min(88, (marker.time / dur) * 100));
    state.activeMarkerId = marker.id;
    els.mpTypeSelect.value = marker.type || 'note';
    els.mpLabelInput.value = marker.label || '';
    els.markerPopover.style.left = `${pct}%`;
    els.markerPopover.classList.remove('hidden');
    renderMarkersLane();
  }

  function addMarkerAtPlayhead(type = 'note', customLabel = '') {
    if (!state.activeProbe || !state.editState) return;
    const meta = MARKER_META[type] || MARKER_META.note;
    const t = Math.max(0, Math.min(state.activeProbe.duration || 0, els.video.currentTime || 0));
    const marker = {
      id: `m_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      time: Number(t.toFixed(2)),
      type,
      label: customLabel || meta.label,
    };
    if (!Array.isArray(state.editState.markers)) state.editState.markers = [];
    state.editState.markers.push(marker);
    state.editState.markers.sort((a, b) => a.time - b.time);
    renderMarkersLane();
    scheduleSaveEdit();
    openMarkerPopover(marker);
    els.mpLabelInput.focus();
    els.mpLabelInput.select();
  }

  function renderMarkersLane() {
    if (!els.timelineMarkersLane) return;
    els.timelineMarkersLane.querySelectorAll('.tl-marker-pin').forEach((el) => el.remove());
    if (!state.activeProbe || !state.editState) return;

    const dur = Math.max(0.01, state.activeProbe.duration || 0.01);
    const markers = state.editState.markers || [];

    for (const m of markers) {
      const meta = MARKER_META[m.type] || MARKER_META.note;
      const pct = Math.max(0, Math.min(100, (m.time / dur) * 100));
      const pin = document.createElement('div');
      pin.className = `tl-marker-pin${state.activeMarkerId === m.id ? ' selected' : ''}`;
      pin.style.left = `${pct}%`;
      pin.title = `${meta.label}${m.label && m.label !== meta.label ? `: ${m.label}` : ''} (${formatTimecode(m.time)})`;

      pin.innerHTML = `
        <div class="tl-marker-badge" style="background:${meta.color}">${meta.svg}</div>
        <div class="tl-marker-stem" style="background:${meta.color}"></div>
      `;

      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        seekTo(m.time);
        if (state.activeMarkerId === m.id) {
          closeMarkerPopover();
        } else {
          openMarkerPopover(m);
        }
      });

      els.timelineMarkersLane.appendChild(pin);
    }
  }

  // =========================================================================
  // OFFLINE LOCAL WHISPER TRANSCRIPT PANEL
  // =========================================================================
  function switchSidebarTab(tabName) {
    state.activeSidebarTab = tabName;
    document.querySelectorAll('.sidebar-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    els.sidebarTabMixer.classList.toggle('hidden', tabName !== 'mixer');
    els.sidebarTabTranscript.classList.toggle('hidden', tabName !== 'transcript');
    if (tabName === 'transcript') {
      refreshWhisperPanelState();
    }
  }

  function populateTranscriptTrackSelect() {
    els.transcriptTrackMode.innerHTML = '';
    const optAuto = document.createElement('option');
    optAuto.value = 'voice_auto';
    optAuto.textContent = 'Voice Tracks (Mic / Discord)';
    els.transcriptTrackMode.appendChild(optAuto);

    const optMix = document.createElement('option');
    optMix.value = 'active_mix';
    optMix.textContent = 'Active Mixer Tracks';
    els.transcriptTrackMode.appendChild(optMix);

    const tracks = (state.activeProbe && state.activeProbe.audioTracks) || [];
    tracks.forEach((t) => {
      const cfg = (state.editState && state.editState.mixer && state.editState.mixer[t.audioIndex]) || {};
      const opt = document.createElement('option');
      opt.value = `track_${t.audioIndex}`;
      opt.textContent = cfg.label || t.embeddedName || `Track ${t.audioIndex + 1}`;
      els.transcriptTrackMode.appendChild(opt);
    });
  }

  async function refreshWhisperPanelState() {
    try {
      state.whisperInfo = await window.clipdeck.transcript.listModels();
    } catch (_) {
      return;
    }

    const info = state.whisperInfo;
    if (!info.whisperSupported) {
      els.transcriptUnsupported.classList.remove('hidden');
      els.transcriptModelSetup.classList.add('hidden');
      els.transcriptControls.classList.add('hidden');
      return;
    }

    els.transcriptUnsupported.classList.add('hidden');
    const hasInstalled = info.models.some((m) => m.installed);

    els.transcriptModelSelect.innerHTML = '';
    for (const m of info.models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.name} (${m.sizeLabel})${m.installed ? ' ✓' : ''}`;
      if (m.id === info.selectedModelId) opt.selected = true;
      els.transcriptModelSelect.appendChild(opt);
    }

    els.transcriptModelSetup.classList.toggle('hidden', hasInstalled);
    els.transcriptControls.classList.toggle('hidden', !hasInstalled);
    renderTranscriptPanel();
  }

  function renderTranscriptPanel() {
    const tr = state.activeTranscript;
    els.transcriptSegmentsList.innerHTML = '';

    if (!tr || !Array.isArray(tr.segments) || tr.segments.length === 0) {
      els.transcriptSegmentsList.innerHTML = `<div class="ts-empty">${
        tr
          ? 'No speech detected on the selected audio track(s). Try switching the track dropdown above and transcribing again.'
          : 'Click <strong>Transcribe</strong> to generate clickable, searchable timestamps from your clip\'s voice tracks.'
      }</div>`;
      els.transcriptFooter.classList.add('hidden');
      return;
    }

    els.transcriptFooter.classList.remove('hidden');
    for (const seg of tr.segments) {
      const row = document.createElement('div');
      row.className = 'ts-line';
      row.dataset.start = String(seg.start);
      row.dataset.end = String(seg.end);
      row.innerHTML = `
        <span class="ts-time">${formatDurationShort(seg.start)}</span>
        <span class="ts-text">${escapeHtml(seg.text)}</span>
        <button type="button" class="ts-pin-btn" title="Pin this quote as a marker on the timeline">Pin</button>
      `;

      row.addEventListener('click', () => {
        seekTo(seg.start);
      });

      row.querySelector('.ts-pin-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        seekTo(seg.start);
        addMarkerAtPlayhead('note', seg.text.slice(0, 48));
      });

      els.transcriptSegmentsList.appendChild(row);
    }
  }

  function highlightActiveTranscriptLine(currentTime) {
    if (state.activeSidebarTab !== 'transcript' || !state.activeTranscript) return;
    els.transcriptSegmentsList.querySelectorAll('.ts-line').forEach((row) => {
      const s = Number(row.dataset.start);
      const e = Number(row.dataset.end);
      row.classList.toggle('active-line', currentTime >= s && currentTime <= e + 0.25);
    });
  }

  function renderCutSegments() {
    els.cutSegmentsLayer.innerHTML = '';
    if (!state.activeProbe || !state.editState) return;
    const dur = Math.max(0.01, state.activeProbe.duration || 0.01);

    for (const cut of state.editState.cutSegments || []) {
      const leftPct = Math.max(0, Math.min(100, (cut.start / dur) * 100));
      const widthPct = Math.max(0.5, Math.min(100 - leftPct, ((cut.end - cut.start) / dur) * 100));

      const segEl = document.createElement('div');
      segEl.className = 'cut-segment';
      segEl.style.left = `${leftPct}%`;
      segEl.style.width = `${widthPct}%`;

      segEl.innerHTML = `
        <div class="cut-edge left" title="Drag left cut edge"></div>
        <button type="button" class="cut-restore-btn" title="Restore cut segment">&times; Restore</button>
        <div class="cut-edge right" title="Drag right cut edge"></div>
      `;

      segEl.querySelector('.cut-restore-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        state.editState.cutSegments = state.editState.cutSegments.filter((c) => c.id !== cut.id);
        updateTimelineUI();
        scheduleSaveEdit();
      });

      const leftEdge = segEl.querySelector('.cut-edge.left');
      const rightEdge = segEl.querySelector('.cut-edge.right');

      leftEdge.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        startTimelineDrag('cut-left', e, cut);
      });
      rightEdge.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        startTimelineDrag('cut-right', e, cut);
      });

      els.cutSegmentsLayer.appendChild(segEl);
    }
  }

  function clientXToTime(clientX) {
    const rect = els.timelineTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const dur = (state.activeProbe && state.activeProbe.duration) || 0;
    return ratio * dur;
  }

  function showTooltipAt(timeSec) {
    const dur = Math.max(0.01, (state.activeProbe && state.activeProbe.duration) || 0.01);
    const pct = Math.max(0, Math.min(100, (timeSec / dur) * 100));
    els.timelineTooltip.style.left = `${pct}%`;
    els.timelineTooltip.textContent = formatTimecode(timeSec);
    els.timelineTooltip.classList.remove('hidden');
  }

  function hideTooltip() {
    els.timelineTooltip.classList.add('hidden');
  }

  let dragMode = null; // 'scrub' | 'in' | 'out' | 'cut-left' | 'cut-right'
  let dragTargetCut = null;
  let dragWasPlaying = false;
  let lastDragTime = 0;
  let lastDragSeekMs = 0;
  let lastSeekSettledMs = 0;
  let resumeAudioAfterSeek = false;

  function previewVideoFrameDuringDrag(timeSec, force = false) {
    if (!state.activeProbe) return;
    const dur = state.activeProbe.duration || 0;
    const clamped = Math.max(0, Math.min(dur, timeSec));
    lastDragTime = clamped;
    els.tcCurrent.textContent = formatTimecode(clamped);
    els.playhead.style.left = `${dur > 0 ? (clamped / dur) * 100 : 0}%`;

    const now = performance.now();
    if (force || (!els.video.seeking && now - lastDragSeekMs >= 40)) {
      lastDragSeekMs = now;
      els.video.currentTime = clamped;
    }
  }

  function startTimelineDrag(mode, event, cutObj = null) {
    if (!state.activeProbe || !state.editState) return;
    dragMode = mode;
    dragTargetCut = cutObj;
    dragWasPlaying = !els.video.paused;
    resumeAudioAfterSeek = false;

    // Pause cleanly during drag so audio never stutters or replays while fine-tuning
    if (!els.video.paused) {
      els.video.pause();
    }
    audioEngine.pauseAll();

    if (mode === 'in') els.handleIn.classList.add('dragging');
    if (mode === 'out') els.handleOut.classList.add('dragging');
    handleTimelinePointerMove(event, true);
  }

  function handleTimelinePointerMove(event, force = false) {
    if (!dragMode || !state.activeProbe || !state.editState) return;
    const dur = state.activeProbe.duration || 0;
    const t = clientXToTime(event.clientX);
    const minGap = 0.25;

    if (dragMode === 'scrub') {
      previewVideoFrameDuringDrag(t, force);
      showTooltipAt(t);
    } else if (dragMode === 'in') {
      state.editState.trimStart = Math.max(0, Math.min(state.editState.trimEnd - minGap, t));
      previewVideoFrameDuringDrag(state.editState.trimStart, force);
      showTooltipAt(state.editState.trimStart);
      updateTimelineUI();
      scheduleSaveEdit();
    } else if (dragMode === 'out') {
      state.editState.trimEnd = Math.min(dur, Math.max(state.editState.trimStart + minGap, t));
      previewVideoFrameDuringDrag(state.editState.trimEnd, force);
      showTooltipAt(state.editState.trimEnd);
      updateTimelineUI();
      scheduleSaveEdit();
    } else if (dragMode === 'cut-left' && dragTargetCut) {
      dragTargetCut.start = Math.max(
        state.editState.trimStart + 0.1,
        Math.min(dragTargetCut.end - minGap, t)
      );
      previewVideoFrameDuringDrag(dragTargetCut.start, force);
      showTooltipAt(dragTargetCut.start);
      updateTimelineUI();
      scheduleSaveEdit();
    } else if (dragMode === 'cut-right' && dragTargetCut) {
      dragTargetCut.end = Math.min(
        state.editState.trimEnd - 0.1,
        Math.max(dragTargetCut.start + minGap, t)
      );
      previewVideoFrameDuringDrag(dragTargetCut.end, force);
      showTooltipAt(dragTargetCut.end);
      updateTimelineUI();
      scheduleSaveEdit();
    }
  }

  function endTimelineDrag() {
    if (!dragMode) return;
    const finishedMode = dragMode;
    const shouldResume = finishedMode === 'scrub' && dragWasPlaying;
    els.handleIn.classList.remove('dragging');
    els.handleOut.classList.remove('dragging');
    dragMode = null;
    dragTargetCut = null;
    dragWasPlaying = false;
    hideTooltip();

    // Commit exact final frame and align audio silently
    lastSeekSettledMs = performance.now();
    els.video.currentTime = lastDragTime;
    audioEngine.pauseAll(lastDragTime);

    if (shouldResume) {
      resumeAudioAfterSeek = true;
      els.video.play().catch(() => {});
    }
  }

  function addMiddleCutSegment() {
    if (!state.activeProbe || !state.editState) return;
    const { trimStart, trimEnd } = state.editState;
    const span = trimEnd - trimStart;
    if (span < 1.2) {
      showToast('Kept range is too short to insert a middle cut.', 'error');
      return;
    }

    const cur = els.video.currentTime;
    const center = cur > trimStart + 0.4 && cur < trimEnd - 0.4 ? cur : (trimStart + trimEnd) / 2;
    const cutLen = Math.min(4.0, Math.max(0.8, span * 0.16));
    let start = Math.max(trimStart + 0.25, center - cutLen / 2);
    let end = Math.min(trimEnd - 0.25, start + cutLen);
    if (end - start < 0.3) return;

    state.editState.cutSegments.push({
      id: `cut_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      start,
      end,
      enabled: true,
    });
    updateTimelineUI();
    scheduleSaveEdit();
  }

  // =========================================================================
  // VIDEO PLAYBACK & SYNC LOOP
  // =========================================================================
  function seekTo(timeSec) {
    if (!state.activeProbe) return;
    const dur = state.activeProbe.duration || 0;
    const clamped = Math.max(0, Math.min(dur, timeSec));
    const wasPlaying = !els.video.paused;

    lastSeekSettledMs = performance.now();
    // Pause audio until video seek settles so it never replays/stutters twice
    audioEngine.pauseAll(clamped);
    resumeAudioAfterSeek = wasPlaying;

    els.video.currentTime = clamped;
    els.tcCurrent.textContent = formatTimecode(clamped);
    const pct = dur > 0 ? (clamped / dur) * 100 : 0;
    els.playhead.style.left = `${pct}%`;
  }

  function togglePlay() {
    if (!state.activeClip) return;
    if (els.video.paused) {
      // If playhead is outside kept bounds, jump to trimStart cleanly
      if (
        state.editState &&
        (els.video.currentTime < state.editState.trimStart - 0.05 ||
          els.video.currentTime >= state.editState.trimEnd - 0.05)
      ) {
        seekTo(state.editState.trimStart);
      }
      els.video.play().catch(() => {});
    } else {
      els.video.pause();
    }
  }

  function updatePlayIcon() {
    const playing = !els.video.paused;
    els.iconPlay.classList.toggle('hidden', playing);
    els.iconPause.classList.toggle('hidden', !playing);
  }

  function animationLoop() {
    if (state.activeClip && state.activeProbe && state.editState) {
      const video = els.video;
      const cur = video.currentTime || 0;
      const dur = Math.max(0.01, state.activeProbe.duration || 0.01);

      if (!dragMode) {
        els.tcCurrent.textContent = formatTimecode(cur);
        els.playhead.style.left = `${Math.max(0, Math.min(100, (cur / dur) * 100))}%`;
      }

      if (!video.paused && !video.seeking && !dragMode) {
        // Skip over greyed-out middle cut segments seamlessly during preview
        for (const cut of state.editState.cutSegments || []) {
          if (cut.enabled !== false && cur >= cut.start && cur < cut.end - 0.04) {
            seekTo(cut.end);
            break;
          }
        }

        // Respect Out point boundary
        if (!video.seeking && cur >= state.editState.trimEnd) {
          if (state.loopKept) {
            seekTo(state.editState.trimStart);
          } else {
            video.pause();
            seekTo(state.editState.trimEnd);
          }
        }

        // Tight A/V drift guard (only after post-seek grace period so seeks never double-replay)
        if (!video.seeking && performance.now() - lastSeekSettledMs > 350) {
          audioEngine.syncTime(video.currentTime, false);
        }
      }

      audioEngine.updateMeters(!video.paused && !video.seeking && !dragMode);
      highlightActiveTranscriptLine(cur);
    }
    requestAnimationFrame(animationLoop);
  }

  // =========================================================================
  // SETTINGS MODAL
  // =========================================================================
  async function refreshCacheInfo() {
    try {
      const info = await window.clipdeck.config.getCacheInfo();
      els.cacheSizeBadge.textContent = formatBytes(info.bytes);
      els.cachePathText.textContent = info.path;
    } catch (_) {}
  }

  function renderSettingsFoldersList() {
    els.cfgFoldersList.innerHTML = '';
    const rows = state.draftClipsFolders.length > 0 ? state.draftClipsFolders : [''];

    rows.forEach((folderPath, idx) => {
      const row = document.createElement('div');
      row.className = 'folder-item-row';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'input-dark';
      input.value = folderPath;
      input.placeholder =
        idx === 0
          ? 'Select a clips folder (e.g., C:\\Users\\You\\Videos or Z:\\Clips)...'
          : 'Additional scan folder path...';
      input.addEventListener('input', () => {
        if (state.draftClipsFolders.length === 0) state.draftClipsFolders.push('');
        state.draftClipsFolders[idx] = input.value;
      });

      const browseBtn = document.createElement('button');
      browseBtn.type = 'button';
      browseBtn.className = 'btn-secondary-sm';
      browseBtn.textContent = 'Browse...';
      browseBtn.addEventListener('click', async () => {
        const picked = await window.clipdeck.config.pickFolder(
          'Select Source Clips Folder',
          input.value
        );
        if (!picked) return;
        if (state.draftClipsFolders.length === 0) state.draftClipsFolders.push('');
        state.draftClipsFolders[idx] = picked;
        renderSettingsFoldersList();
      });

      row.appendChild(input);
      row.appendChild(browseBtn);

      if (state.draftClipsFolders.length > 0) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'folder-remove-btn';
        removeBtn.title = 'Remove scan folder';
        removeBtn.innerHTML = '&times;';
        removeBtn.addEventListener('click', () => {
          state.draftClipsFolders.splice(idx, 1);
          renderSettingsFoldersList();
        });
        row.appendChild(removeBtn);
      }

      els.cfgFoldersList.appendChild(row);
    });
  }

  async function openSettingsModal(isFirstRun = false) {
    els.settingsModalTitle.textContent = isFirstRun
      ? 'Welcome to ClipDeck — Quick Setup'
      : 'ClipDeck Settings';
    const existingFolders =
      state.config && Array.isArray(state.config.clipsFolders) && state.config.clipsFolders.length > 0
        ? [...state.config.clipsFolders]
        : state.config && state.config.clipsFolder
        ? [state.config.clipsFolder]
        : [];
    state.draftClipsFolders = existingFolders;
    renderSettingsFoldersList();
    els.cfgExportFolder.value = (state.config && state.config.exportFolder) || '';
    els.cfgPrecacheAudio.checked = !(state.config && state.config.precacheVisibleAudio === false);
    els.cfgMinimizeTray.checked = !(state.config && state.config.minimizeToTray === false);
    els.cfgAutoTagGame.checked = !(state.config && state.config.autoTagNewClips === false);

    const defaults = (state.config && state.config.defaultTrackNames) || DEFAULT_TRACK_NAMES;
    const defaultMuted = (state.config && state.config.defaultTrackMuted) || DEFAULT_TRACK_MUTED;
    els.cfgTrackInputs.forEach((inp, i) => {
      inp.value = defaults[i] || `Track ${i + 1}`;
    });
    els.cfgTrackMuteBtns.forEach((btn, i) => {
      btn.classList.toggle('active', Boolean(defaultMuted[i]));
    });
    els.cfgTrackPreset.value = '';

    updateCapabilityUI();

    els.settingsModal.classList.remove('hidden');
    refreshCacheInfo();
  }

  function closeSettingsModal() {
    els.settingsModal.classList.add('hidden');
  }

  // =========================================================================
  // EXPORT MODAL & NATIVE DRAG-TO-DISCORD BAR
  // =========================================================================
  function updateExportModalUI() {
    const mode = state.selectedExportMode;
    els.exportModeList.querySelectorAll('.mode-card').forEach((card) => {
      const isSelected = card.dataset.mode === mode;
      card.classList.toggle('selected', isSelected);
      const radio = card.querySelector('input[type="radio"]');
      if (radio) radio.checked = isSelected;
    });

    const isShare = mode === 'share';
    els.sharePresetRow.classList.toggle('hidden', !isShare);
    els.shareBitrateHint.classList.toggle('hidden', !isShare);

    if (isShare) {
      els.sharePresetRow.querySelectorAll('.preset-pill').forEach((p) => {
        p.classList.toggle('active', p.dataset.preset === state.selectedSharePreset);
      });
      const keptDur = Math.max(0.5, getKeptDuration());
      const targets = {
        discord_10: { mb: 9.2, audio: keptDur > 75 ? 128 : 160 },
        discord_25: { mb: 23.6, audio: 160 },
        target_50: { mb: 48.0, audio: 192 },
      };
      const t = targets[state.selectedSharePreset];
      if (!t) {
        els.shareBitrateHint.textContent = 'Constant Quality (CQ 20) • 192 kbps AAC stereo • Clean CFR';
      } else {
        const vKbps = Math.max(
          350,
          Math.floor((t.mb * 1024 * 1024 * 8 - t.audio * 1000 * keptDur) / keptDur / 1000)
        );
        const notes = [];
        if (vKbps < 2200) notes.push('720p');
        if (vKbps < 1300) notes.push('30fps');
        const extra = notes.length > 0 ? ` • Auto ${notes.join(' ')} CFR` : ' • 60fps CFR';
        els.shareBitrateHint.textContent = `Target ~${vKbps.toLocaleString()} kbps video + ${t.audio} kbps AAC${extra}`;
      }
    }
  }

  function openExportModal() {
    if (!state.activeClip || !state.editState) return;
    saveActiveEditNow(true);

    const keptDur = getKeptDuration();
    const cutCount = (state.editState.cutSegments || []).filter((c) => c.enabled !== false).length;
    const cutsNote = cutCount > 0 ? ` • ${cutCount} middle cut${cutCount > 1 ? 's' : ''} removed` : '';
    els.exportSummaryLine.textContent = `Kept duration: ${formatTimecode(keptDur)}${cutsNote}`;

    els.exportEncoderBadge.textContent =
      state.capabilities && state.capabilities.preferredHwEncoder
        ? state.capabilities.preferredHwLabel
        : 'libx264 (CPU)';

    els.exportFilenameInput.value = state.editState.title || state.activeClip.baseName;
    els.exportDestHint.textContent = `Destination: ${state.config.exportFolder}`;

    updateExportModalUI();
    els.exportModal.classList.remove('hidden');
  }

  function closeExportModal() {
    els.exportModal.classList.add('hidden');
  }

  function showExportProgressBar(label, pct) {
    els.shareBar.classList.remove('hidden');
    els.exportProgressStrip.classList.remove('hidden');
    els.readyShareStrip.classList.add('hidden');
    els.expProgLabel.textContent = label;
    els.expProgPct.textContent = `${pct}%`;
    els.expProgFill.style.width = `${pct}%`;
  }

  function showReadyShareBar(result) {
    state.lastExport = result;
    const name = result.outputPath.split(/[\\/]/).pop();
    els.shareBar.classList.remove('hidden');
    els.exportProgressStrip.classList.add('hidden');
    els.readyShareStrip.classList.remove('hidden');
    els.shareFileName.textContent = name;
    els.shareFileStats.textContent = `${formatBytes(result.fileSize)} • ${result.encoderUsed}`;
  }

  async function runExport() {
    if (!state.activeClip || !state.editState) return;
    if (state.activeExportJobId) {
      showToast('An export is already running.', 'error');
      return;
    }

    const mode = state.selectedExportMode;
    const preset = state.selectedSharePreset;
    const customFilename = els.exportFilenameInput.value.trim() || state.editState.title;

    closeExportModal();
    const modeNames = {
      full_mixed: 'Exporting Full Quality + Mixed Audio...',
      share: 'Encoding Share Export...',
      lossless: 'Lossless Stream Copy...',
      fcpxml: 'Writing DaVinci Resolve FCPXML...',
    };
    showExportProgressBar(modeNames[mode] || 'Exporting...', 0);

    try {
      const result = await window.clipdeck.export.start({
        clipId: state.activeClip.clipId,
        editState: state.editState,
        mode,
        preset,
        customFilename,
      });
      state.activeExportJobId = null;
      showReadyShareBar(result);
      showToast(`Export complete (${formatBytes(result.fileSize)})`, 'success');
    } catch (err) {
      state.activeExportJobId = null;
      els.exportProgressStrip.classList.add('hidden');
      if (state.lastExport) {
        els.readyShareStrip.classList.remove('hidden');
      } else {
        els.shareBar.classList.add('hidden');
      }
      if (!String(err.message).includes('cancelled')) {
        showToast(`Export failed: ${err.message}`, 'error');
      } else {
        showToast('Export cancelled.');
      }
    }
  }

  function updateEditedButtons() {
    els.filterEditedGroup.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.edited === state.editedFilter);
    });
  }

  // =========================================================================
  // WIRE UP EVENTS & IPC SUBSCRIPTIONS
  // =========================================================================
  function bindEvents() {
    // Window controls
    $('win-min').addEventListener('click', () => window.clipdeck.window.minimize());
    $('win-max').addEventListener('click', () => window.clipdeck.window.maximizeToggle());
    $('win-close').addEventListener('click', () => window.clipdeck.window.close());

    window.clipdeck.window.onMaximizedChange((isMax) => {
      $('win-max-icon').innerHTML = isMax
        ? '<path d="M3.5 2h6.5v6.5M2 4h6.5v6.5H2z" fill="none" stroke="currentColor" stroke-width="1.2"/>'
        : '<rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/>';
    });

    // Topbar buttons
    $('btn-open-settings').addEventListener('click', () => openSettingsModal(false));
    $('btn-rescan-top').addEventListener('click', async () => {
      await loadLibrary();
      showToast('Library rescanned.', 'success');
    });

    // Gallery controls
    els.gallerySearch.addEventListener('input', () => {
      state.searchQuery = els.gallerySearch.value;
      els.gallerySearchClear.classList.toggle('hidden', !state.searchQuery);
      renderGallery();
    });
    els.gallerySearchClear.addEventListener('click', () => {
      state.searchQuery = '';
      els.gallerySearch.value = '';
      els.gallerySearchClear.classList.add('hidden');
      renderGallery();
    });
    els.filterEditedGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.editedFilter = btn.dataset.edited;
      updateEditedButtons();
      renderGallery();
    });
    els.gallerySort.addEventListener('change', () => {
      state.sortBy = els.gallerySort.value;
      renderGallery();
    });

    // Bulk Game Tagging in Gallery
    els.bulkSelectToggle.addEventListener('click', () => {
      state.bulkSelectMode = !state.bulkSelectMode;
      if (!state.bulkSelectMode) state.bulkSelectedIds.clear();
      updateBulkBarUI();
      renderGallery();
    });
    $('btn-bulk-cancel').addEventListener('click', () => {
      state.bulkSelectMode = false;
      state.bulkSelectedIds.clear();
      updateBulkBarUI();
      renderGallery();
    });
    $('btn-bulk-select-all').addEventListener('click', () => {
      for (const c of getFilteredClips()) {
        state.bulkSelectedIds.add(c.clipId);
      }
      updateBulkBarUI();
      renderGallery();
    });
    $('btn-bulk-apply-game').addEventListener('click', async () => {
      const ids = Array.from(state.bulkSelectedIds);
      if (ids.length === 0) {
        showToast('Select at least one clip first.', 'error');
        return;
      }
      const gameName = els.bulkGameInput.value.trim();
      const updated = await window.clipdeck.clip.setGameBulk(ids, gameName);
      for (const u of updated) {
        const c = state.clips.find((x) => x.clipId === u.clipId);
        if (c) {
          c.game = u.game;
          c.edited = u.edited;
        }
      }
      state.bulkSelectedIds.clear();
      state.bulkSelectMode = false;
      els.bulkGameInput.value = '';
      updateBulkBarUI();
      renderSubfolderPills();
      renderGallery();
      showToast(
        gameName
          ? `Tagged ${updated.length} clip(s) as "${gameName}".`
          : `Cleared custom game tag on ${updated.length} clip(s).`,
        'success'
      );
    });

    // Editor navigation & metadata
    $('btn-back-gallery').addEventListener('click', backToGallery);
    els.btnPrevClip.addEventListener('click', () => openAdjacentClip(-1));
    els.btnNextClip.addEventListener('click', () => openAdjacentClip(1));
    $('btn-reveal-source').addEventListener('click', () => {
      if (state.activeClip) {
        window.clipdeck.clip.revealSource(state.activeClip.filePath);
      }
    });
    $('btn-open-export').addEventListener('click', openExportModal);

    els.editorTitleInput.addEventListener('input', () => {
      if (!state.editState) return;
      state.editState.title = els.editorTitleInput.value;
      els.breadcrumbText.textContent = state.editState.title || state.activeClip.baseName;
      scheduleSaveEdit();
    });
    els.editorGameInput.addEventListener('input', () => {
      if (!state.editState) return;
      state.editState.game = els.editorGameInput.value.trim();
      scheduleSaveEdit();
    });
    els.editorTagsInput.addEventListener('input', () => {
      if (!state.editState) return;
      state.editState.tags = els.editorTagsInput.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      scheduleSaveEdit();
    });

    // Sidebar Tabs (Mixer / Transcript)
    document.querySelectorAll('.sidebar-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchSidebarTab(btn.dataset.tab));
    });

    // Whisper Model Download & Local Transcription
    els.btnDownloadWhisper.addEventListener('click', async () => {
      const modelId = els.transcriptModelSelect.value || 'tiny.en';
      els.btnDownloadWhisper.disabled = true;
      els.whisperDlProgress.classList.remove('hidden');
      els.whisperDlText.textContent = 'Starting download...';
      els.whisperDlFill.style.width = '4%';
      try {
        await window.clipdeck.transcript.downloadModel(modelId);
        showToast('Local Whisper voice model installed!', 'success');
        await refreshWhisperPanelState();
      } catch (err) {
        showToast(`Model download failed: ${err.message}`, 'error');
      } finally {
        els.btnDownloadWhisper.disabled = false;
        els.whisperDlProgress.classList.add('hidden');
      }
    });

    els.btnRunTranscript.addEventListener('click', async () => {
      if (!state.activeClip) return;
      els.btnRunTranscript.disabled = true;
      els.transcriptRunProgress.classList.remove('hidden');
      els.transcriptRunText.textContent = 'Preparing audio...';
      els.transcriptRunFill.style.width = '10%';
      try {
        const res = await window.clipdeck.transcript.run({
          clipId: state.activeClip.clipId,
          editState: state.editState,
          trackMode: els.transcriptTrackMode.value,
        });
        state.activeTranscript = res;
        const libClip = state.clips.find((c) => c.clipId === state.activeClip.clipId);
        if (libClip) {
          libClip.transcriptText = res.fullText || '';
          libClip.hasTranscript = res.segments.length > 0;
        }
        renderTranscriptPanel();
        showToast(
          res.segments.length > 0
            ? `Transcribed ${res.segments.length} line(s) from ${res.trackSummary}.`
            : 'No speech detected on selected track(s).',
          'success'
        );
      } catch (err) {
        showToast(`Transcription error: ${err.message}`, 'error');
      } finally {
        els.btnRunTranscript.disabled = false;
        els.transcriptRunProgress.classList.add('hidden');
      }
    });

    $('btn-copy-transcript').addEventListener('click', async () => {
      if (!state.activeTranscript || !state.activeTranscript.fullText) return;
      await window.clipdeck.config.copyText(state.activeTranscript.fullText);
      showToast('Transcript copied to clipboard.', 'success');
    });

    $('btn-export-srt').addEventListener('click', async () => {
      if (!state.activeClip || !state.activeTranscript) return;
      try {
        const { outputPath } = await window.clipdeck.transcript.exportSrt({
          clipId: state.activeClip.clipId,
          segments: state.activeTranscript.segments,
          title: state.editState.title,
        });
        showToast(`Saved .SRT subtitle to export folder.`, 'success');
        window.clipdeck.clip.revealSource(outputPath);
      } catch (err) {
        showToast(`SRT export failed: ${err.message}`, 'error');
      }
    });

    // Timeline Quick Marker Bar & Popover
    $('marker-quick-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('.marker-add-btn');
      if (!btn) return;
      addMarkerAtPlayhead(btn.dataset.mtype || 'note');
    });

    const getActiveMarker = () => {
      if (!state.editState || !state.activeMarkerId) return null;
      return (state.editState.markers || []).find((m) => m.id === state.activeMarkerId) || null;
    };

    els.mpTypeSelect.addEventListener('change', () => {
      const m = getActiveMarker();
      if (!m) return;
      const oldDefault = (MARKER_META[m.type] && MARKER_META[m.type].label) || '';
      m.type = els.mpTypeSelect.value;
      if (!m.label || m.label === oldDefault) {
        m.label = (MARKER_META[m.type] && MARKER_META[m.type].label) || '';
        els.mpLabelInput.value = m.label;
      }
      renderMarkersLane();
      scheduleSaveEdit();
    });

    els.mpLabelInput.addEventListener('input', () => {
      const m = getActiveMarker();
      if (!m) return;
      m.label = els.mpLabelInput.value;
      renderMarkersLane();
      scheduleSaveEdit();
    });

    $('mp-trim-around').addEventListener('click', () => {
      const m = getActiveMarker();
      if (!m || !state.activeProbe || !state.editState) return;
      const dur = state.activeProbe.duration || 0;
      state.editState.trimStart = Math.max(0, m.time - 5);
      state.editState.trimEnd = Math.min(dur, m.time + 5);
      updateTimelineUI();
      scheduleSaveEdit();
      showToast('Snapped trim handles ±5s around marker.', 'success');
    });

    $('mp-delete').addEventListener('click', () => {
      if (!state.editState || !state.activeMarkerId) return;
      state.editState.markers = (state.editState.markers || []).filter(
        (m) => m.id !== state.activeMarkerId
      );
      closeMarkerPopover();
      renderMarkersLane();
      scheduleSaveEdit();
    });

    $('mp-close').addEventListener('click', closeMarkerPopover);
    els.markerPopover.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', (e) => {
      if (!els.markerPopover.classList.contains('hidden') && !e.target.closest('.timeline-markers-lane') && !e.target.closest('#marker-quick-bar')) {
        closeMarkerPopover();
      }
    });

    // Video player & transport
    els.videoViewport.addEventListener('click', () => togglePlay());
    els.btnPlayToggle.addEventListener('click', () => togglePlay());

    $('btn-nudge-back').addEventListener('click', () => seekTo((els.video.currentTime || 0) - 0.05));
    $('btn-nudge-fwd').addEventListener('click', () => seekTo((els.video.currentTime || 0) + 0.05));

    els.btnLoopToggle.addEventListener('click', () => {
      state.loopKept = !state.loopKept;
      els.btnLoopToggle.classList.toggle('active', state.loopKept);
    });

    els.playbackRate.addEventListener('change', () => {
      const r = Number(els.playbackRate.value) || 1;
      els.video.playbackRate = r;
      audioEngine.setRate(r);
    });

    els.video.addEventListener('play', () => {
      updatePlayIcon();
      lastSeekSettledMs = performance.now();
      if (!els.video.seeking && !dragMode) {
        audioEngine.playAll(els.video.currentTime, els.video.playbackRate);
      } else {
        resumeAudioAfterSeek = true;
      }
    });
    els.video.addEventListener('pause', () => {
      resumeAudioAfterSeek = false;
      updatePlayIcon();
      audioEngine.pauseAll(els.video.currentTime);
    });
    els.video.addEventListener('seeked', () => {
      lastSeekSettledMs = performance.now();
      if (dragMode) return;
      if (resumeAudioAfterSeek || !els.video.paused) {
        resumeAudioAfterSeek = false;
        audioEngine.playAll(els.video.currentTime, els.video.playbackRate);
      } else {
        audioEngine.pauseAll(els.video.currentTime);
      }
    });
    els.video.addEventListener('ratechange', () => {
      audioEngine.setRate(els.video.playbackRate);
    });

    // Reset Mixer
    $('btn-reset-mixer').addEventListener('click', () => {
      if (!state.editState || !state.editState.mixer) return;
      const keys = Object.keys(state.editState.mixer);
      const isSingleTrack = keys.length <= 1;
      const defaultMuted =
        (state.config && state.config.defaultTrackMuted) || DEFAULT_TRACK_MUTED;
      for (const k of keys) {
        const idx = Number(k);
        state.editState.mixer[k].volume = 1;
        state.editState.mixer[k].muted = !isSingleTrack && Boolean(defaultMuted[idx]);
        state.editState.mixer[k].solo = false;
      }
      audioEngine.applyMixerState(state.editState.mixer);
      renderMixerPanel();
      drawWaveform();
      scheduleSaveEdit();
    });

    // Timeline actions
    $('btn-set-in').addEventListener('click', () => {
      if (!state.editState) return;
      const t = els.video.currentTime || 0;
      state.editState.trimStart = Math.max(0, Math.min(state.editState.trimEnd - 0.25, t));
      updateTimelineUI();
      scheduleSaveEdit();
    });
    $('btn-set-out').addEventListener('click', () => {
      if (!state.editState || !state.activeProbe) return;
      const t = els.video.currentTime || 0;
      state.editState.trimEnd = Math.min(
        state.activeProbe.duration,
        Math.max(state.editState.trimStart + 0.25, t)
      );
      updateTimelineUI();
      scheduleSaveEdit();
    });
    $('btn-add-cut').addEventListener('click', addMiddleCutSegment);
    $('btn-reset-trim').addEventListener('click', () => {
      if (!state.editState || !state.activeProbe) return;
      state.editState.trimStart = 0;
      state.editState.trimEnd = state.activeProbe.duration || 0;
      state.editState.cutSegments = [];
      updateTimelineUI();
      scheduleSaveEdit();
    });

    // Timeline mouse dragging
    els.handleIn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      startTimelineDrag('in', e);
    });
    els.handleOut.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      startTimelineDrag('out', e);
    });
    els.timelineTrack.addEventListener('mousedown', (e) => {
      if (e.target.closest('.cut-restore-btn') || e.target.closest('.cut-edge')) return;
      startTimelineDrag('scrub', e);
    });
    window.addEventListener('mousemove', handleTimelinePointerMove);
    window.addEventListener('mouseup', endTimelineDrag);
    window.addEventListener('resize', () => {
      if (state.activeClip) drawWaveform();
    });

    // Settings Modal
    $('btn-close-settings').addEventListener('click', closeSettingsModal);
    $('btn-cancel-settings').addEventListener('click', closeSettingsModal);
    $('btn-add-clips-folder').addEventListener('click', async () => {
      const lastFolder = state.draftClipsFolders[state.draftClipsFolders.length - 1] || '';
      const picked = await window.clipdeck.config.pickFolder(
        'Add Source Clips Folder',
        lastFolder
      );
      if (!picked) return;
      const exists = state.draftClipsFolders.some(
        (f) => f.trim().toLowerCase() === picked.trim().toLowerCase()
      );
      if (exists) {
        showToast('That folder is already in your scan list.');
        return;
      }
      // Replace blank placeholder row if present, otherwise append
      const blankIdx = state.draftClipsFolders.findIndex((f) => !f.trim());
      if (blankIdx >= 0) {
        state.draftClipsFolders[blankIdx] = picked;
      } else {
        state.draftClipsFolders.push(picked);
      }
      renderSettingsFoldersList();
    });
    $('btn-add-folder-manual').addEventListener('click', () => {
      state.draftClipsFolders.push('');
      renderSettingsFoldersList();
      const inputs = els.cfgFoldersList.querySelectorAll('input');
      const last = inputs[inputs.length - 1];
      if (last) last.focus();
    });
    $('btn-pick-export').addEventListener('click', async () => {
      const picked = await window.clipdeck.config.pickFolder(
        'Select Export Folder',
        els.cfgExportFolder.value
      );
      if (picked) els.cfgExportFolder.value = picked;
    });
    $('btn-rescan-settings').addEventListener('click', async () => {
      await loadLibrary();
      showToast('Library rescanned.', 'success');
    });
    $('btn-clear-cache').addEventListener('click', async () => {
      await window.clipdeck.config.clearCache();
      await refreshCacheInfo();
      showToast('Local NVMe cache cleared (all edits preserved).', 'success');
      await loadLibrary();
    });
    els.cfgTrackMuteBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.classList.toggle('active');
      });
    });
    els.cfgTrackPreset.addEventListener('change', () => {
      const key = els.cfgTrackPreset.value;
      const preset = AUDIO_TRACK_PRESETS[key];
      if (!preset) return;
      els.cfgTrackInputs.forEach((inp, i) => {
        inp.value = preset.names[i] || `Track ${i + 1}`;
      });
      els.cfgTrackMuteBtns.forEach((btn, i) => {
        btn.classList.toggle('active', Boolean(preset.muted[i]));
      });
      els.cfgTrackPreset.value = '';
      showToast('Applied audio track preset.', 'success');
    });

    const recheckCapabilities = async () => {
      state.capabilities = await window.clipdeck.config.recheckCapabilities();
      updateCapabilityUI();
      showToast(
        state.capabilities.ffmpeg && state.capabilities.ffprobe
          ? `FFmpeg ready (${state.capabilities.preferredHwLabel})`
          : 'FFmpeg still not found in PATH — restart ClipDeck after installing.',
        state.capabilities.ffmpeg && state.capabilities.ffprobe ? 'success' : 'error'
      );
    };
    $('btn-recheck-ffmpeg').addEventListener('click', recheckCapabilities);
    $('btn-recheck-caps-settings').addEventListener('click', recheckCapabilities);
    $('btn-copy-ffmpeg-cmd').addEventListener('click', async () => {
      await window.clipdeck.config.copyText('winget install Gyan.FFmpeg');
      showToast('Copied "winget install Gyan.FFmpeg" to clipboard!', 'success');
    });
    $('btn-save-settings').addEventListener('click', async () => {
      const defaultTrackNames = els.cfgTrackInputs.map(
        (inp, idx) => inp.value.trim() || `Track ${idx + 1}`
      );
      const defaultTrackMuted = els.cfgTrackMuteBtns.map((btn) =>
        btn.classList.contains('active')
      );
      const clipsFolders = state.draftClipsFolders
        .map((f) => String(f || '').trim())
        .filter(Boolean);
      state.config = await window.clipdeck.config.save({
        clipsFolders,
        exportFolder: els.cfgExportFolder.value.trim(),
        defaultTrackNames,
        defaultTrackMuted,
        precacheVisibleAudio: Boolean(els.cfgPrecacheAudio.checked),
        minimizeToTray: Boolean(els.cfgMinimizeTray.checked),
        autoTagNewClips: Boolean(els.cfgAutoTagGame.checked),
      });
      closeSettingsModal();
      await loadLibrary();
      showToast(
        `Settings saved (${clipsFolders.length} scan folder${clipsFolders.length === 1 ? '' : 's'}).`,
        'success'
      );
    });

    // Export Modal
    $('btn-close-export').addEventListener('click', closeExportModal);
    $('btn-cancel-export-modal').addEventListener('click', closeExportModal);
    els.exportModeList.addEventListener('click', (e) => {
      const presetBtn = e.target.closest('.preset-pill');
      if (presetBtn) {
        e.preventDefault();
        state.selectedExportMode = 'share';
        state.selectedSharePreset = presetBtn.dataset.preset;
        updateExportModalUI();
        return;
      }
      const card = e.target.closest('.mode-card');
      if (card) {
        state.selectedExportMode = card.dataset.mode;
        updateExportModalUI();
      }
    });
    $('btn-start-export').addEventListener('click', runExport);

    // Bottom Share / Progress Bar
    $('btn-cancel-export').addEventListener('click', async () => {
      if (state.activeExportJobId) {
        await window.clipdeck.export.cancel(state.activeExportJobId);
      }
    });

    // Native Windows Drag-to-Discord
    els.dragSharePill.addEventListener('dragstart', (e) => {
      e.preventDefault();
      if (state.lastExport && state.lastExport.outputPath) {
        window.clipdeck.export.startDrag(state.lastExport.outputPath);
      }
    });

    $('btn-copy-exported').addEventListener('click', async () => {
      if (!state.lastExport) return;
      const ok = await window.clipdeck.export.copyFile(state.lastExport.outputPath);
      showToast(
        ok ? 'Copied file! Press Ctrl+V directly in Discord.' : 'Could not copy file to clipboard.',
        ok ? 'success' : 'error'
      );
    });
    $('btn-reveal-exported').addEventListener('click', () => {
      if (state.lastExport) {
        window.clipdeck.clip.revealSource(state.lastExport.outputPath);
      }
    });
    $('btn-open-exports-dir').addEventListener('click', () => {
      window.clipdeck.clip.openFolder(state.config && state.config.exportFolder);
    });
    $('btn-dismiss-share').addEventListener('click', () => {
      state.lastExport = null;
      els.readyShareStrip.classList.add('hidden');
      if (!state.activeExportJobId) {
        els.shareBar.classList.add('hidden');
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.exportModal.classList.contains('hidden')) {
          closeExportModal();
          return;
        }
        if (!els.settingsModal.classList.contains('hidden')) {
          closeSettingsModal();
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (state.activeClip) {
          e.preventDefault();
          saveActiveEditNow(false);
          showToast('Clip edit saved locally.', 'success');
        }
        return;
      }

      // Don't hijack typing inside inputs
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!state.activeClip) return;
      if (!els.exportModal.classList.contains('hidden') || !els.settingsModal.classList.contains('hidden')) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault();
        $('btn-set-in').click();
      } else if (e.key.toLowerCase() === 'o') {
        e.preventDefault();
        $('btn-set-out').click();
      } else if (e.key.toLowerCase() === 'x') {
        e.preventDefault();
        addMiddleCutSegment();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        addMarkerAtPlayhead('note');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.altKey) {
          openAdjacentClip(-1);
        } else {
          seekTo((els.video.currentTime || 0) - (e.shiftKey ? 0.5 : 0.05));
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.altKey) {
          openAdjacentClip(1);
        } else {
          seekTo((els.video.currentTime || 0) + (e.shiftKey ? 0.5 : 0.05));
        }
      }
    });

    // Main Process Push Events
    window.clipdeck.library.onThumbnailReady((info) => {
      updateCardMetadataInDom(info);
    });

    window.clipdeck.library.onAudioCached((info) => {
      updateCardMetadataInDom(info);
    });

    window.clipdeck.library.onPrecacheStatus((status) => {
      updateTitlebarStatus(status);
    });

    window.clipdeck.library.onClipsUpdated((res) => {
      state.clips = res.clips || [];
      state.subfolders = res.subfolders || [];
      state.folderMissing = Boolean(res.folderMissing);
      renderSubfolderPills();
      if (!state.activeClip) {
        renderGallery();
      }
    });

    window.clipdeck.clip.onProxyProgress((msg) => {
      if (!state.activeClip || msg.clipId !== state.activeClip.clipId) return;

      if (msg.status === 'loading') {
        els.proxyBanner.classList.remove('hidden');
        els.proxyBannerText.textContent = msg.stage || 'Extracting isolated audio tracks...';
        els.proxyBarFill.style.width = `${Math.max(6, msg.percent || 0)}%`;
      } else if (msg.status === 'ready') {
        els.proxyBanner.classList.add('hidden');
        state.proxiesReady = true;
        state.waveforms = msg.waveforms || [];
        els.mixerSubtitle.textContent = `${(msg.tracks || []).length} tracks synced via Web Audio`;
        audioEngine.loadTracks(msg.tracks || [], els.video, state.editState.mixer);
        drawWaveform();
        // Now that the open clip is ready, pre-cache the next/prev clips for rapid flipping!
        precacheAdjacentEditorClips();
      } else if (msg.status === 'error') {
        els.proxyBanner.classList.add('hidden');
        els.mixerSubtitle.textContent = 'Audio proxy error';
        showToast(`Audio extraction error: ${msg.error}`, 'error');
      }
    });

    window.clipdeck.export.onProgress((ev) => {
      if (ev.status === 'running') {
        state.activeExportJobId = ev.jobId;
        els.expProgPct.textContent = `${ev.percent || 0}%`;
        els.expProgFill.style.width = `${ev.percent || 0}%`;
      }
    });

    window.clipdeck.transcript.onModelProgress((ev) => {
      els.whisperDlText.textContent = `Downloading model... ${ev.pct || 0}%`;
      els.whisperDlFill.style.width = `${ev.pct || 0}%`;
    });

    window.clipdeck.transcript.onProgress((ev) => {
      if (!state.activeClip || ev.clipId !== state.activeClip.clipId) return;
      els.transcriptRunText.textContent = ev.stage || 'Transcribing...';
      els.transcriptRunFill.style.width = `${ev.percent || 0}%`;
    });
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  async function init() {
    bindEvents();
    requestAnimationFrame(animationLoop);

    state.config = await window.clipdeck.config.get();
    state.capabilities = await window.clipdeck.config.getCapabilities();
    updateCapabilityUI();

    await loadLibrary();

    // First-run: open clean setup modal if no source clips folder is chosen yet
    const hasInitialFolders =
      (Array.isArray(state.config.clipsFolders) && state.config.clipsFolders.length > 0) ||
      Boolean(state.config.clipsFolder);
    if (!hasInitialFolders) {
      openSettingsModal(true);
    }
  }

  init();
})();
