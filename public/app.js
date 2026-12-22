import {
  formatTime,
  getTranscriptDuration,
  parseTimestampToSeconds,
  parseTranscript,
  snapToBoundary
} from '/lib/transcript.mjs';
import { findClipsHeuristic } from '/lib/clip-scorer.mjs';
import {
  buildFfmpegCommand,
  exportBashScript,
  exportClipSrt,
  exportCsv,
  exportEdl,
  exportPowerShellScript,
  slugify
} from '/lib/exporters.mjs';
import { DEMO_PROJECT } from '/demo-data.js';

const STORAGE_SETTINGS_KEY = 'clipforge_settings_v1';

const state = {
  projectId: null,
  projectName: 'Untitled Video Project',
  isDemo: false,
  videoFile: null,
  videoObjectUrl: null,
  videoFileName: 'input.mp4',
  duration: 0,
  currentTime: 0,
  isPlaying: false,
  segments: [],
  clips: [],
  selectedClipId: null,
  energyCurve: [],
  audioEnergy: null,
  aspectRatio: '16-9',
  cropPan: 50,
  showCaptions: true,
  loopClip: true,
  zoom: 1,
  searchQuery: '',
  filter: 'all',
  sort: 'score',
  capabilities: null,
  settings: loadSettings(),
  isRecording: false,
  demoTimer: null
};

const $ = (id) => document.getElementById(id);

const els = {
  projectTitleInput: $('projectTitleInput'),
  badgeEngine: $('badgeEngine'),
  badgeFfmpeg: $('badgeFfmpeg'),
  videoFileInput: $('videoFileInput'),
  transcriptFileInput: $('transcriptFileInput'),
  dropzone: $('dropzone'),
  emptyStage: $('emptyStage'),
  viewportWrap: $('viewportWrap'),
  aspectFrame: $('aspectFrame'),
  videoEl: $('videoEl'),
  demoCanvas: $('demoCanvas'),
  captionOverlay: $('captionOverlay'),
  activeClipPill: $('activeClipPill'),
  recordingIndicator: $('recordingIndicator'),
  recProgress: $('recProgress'),
  transportBar: $('transportBar'),
  playIcon: $('playIcon'),
  pauseIcon: $('pauseIcon'),
  timecodeReadout: $('timecodeReadout'),
  cropSliderWrap: $('cropSliderWrap'),
  cropPanSlider: $('cropPanSlider'),
  btnCaptionsToggle: $('btnCaptionsToggle'),
  btnLoopClip: $('btnLoopClip'),
  speedSelect: $('speedSelect'),
  timelineCard: $('timelineCard'),
  timelineStats: $('timelineStats'),
  timelineScroll: $('timelineScroll'),
  timelineTrack: $('timelineTrack'),
  timelineRuler: $('timelineRuler'),
  heatmapCanvas: $('heatmapCanvas'),
  clipsLane: $('clipsLane'),
  playhead: $('playhead'),
  transcriptCount: $('transcriptCount'),
  transcriptSearch: $('transcriptSearch'),
  transcriptList: $('transcriptList'),
  btnTranscribeWhisper: $('btnTranscribeWhisper'),
  providerSelect: $('providerSelect'),
  providerHint: $('providerHint'),
  styleSelect: $('styleSelect'),
  minDurationInput: $('minDurationInput'),
  maxDurationInput: $('maxDurationInput'),
  maxClipsInput: $('maxClipsInput'),
  topicInput: $('topicInput'),
  customPromptInput: $('customPromptInput'),
  btnScanAudio: $('btnScanAudio'),
  btnAnalyzeGeminiVideo: $('btnAnalyzeGeminiVideo'),
  signalStatus: $('signalStatus'),
  btnFindClips: $('btnFindClips'),
  findProgress: $('findProgress'),
  findProgressText: $('findProgressText'),
  clipsTabCount: $('clipsTabCount'),
  clipFilterSelect: $('clipFilterSelect'),
  clipSortSelect: $('clipSortSelect'),
  clipsList: $('clipsList'),
  editorEmpty: $('editorEmpty'),
  editorContent: $('editorContent'),
  edScore: $('edScore'),
  edTitle: $('edTitle'),
  edCategory: $('edCategory'),
  edDurationLabel: $('edDurationLabel'),
  btnEdStar: $('btnEdStar'),
  btnEdApprove: $('btnEdApprove'),
  edStartInput: $('edStartInput'),
  edEndInput: $('edEndInput'),
  breakdownBars: $('breakdownBars'),
  edReason: $('edReason'),
  edCaption: $('edCaption'),
  edHashtags: $('edHashtags'),
  btnFfmpegCutClip: $('btnFfmpegCutClip'),
  toastStack: $('toastStack')
};

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_SETTINGS_KEY) || '{}');
    return {
      geminiKey: saved.geminiKey || '',
      geminiModel: saved.geminiModel || 'gemini-2.5-flash',
      openaiBaseUrl: saved.openaiBaseUrl || 'https://api.openai.com/v1',
      openaiKey: saved.openaiKey || '',
      openaiModel: saved.openaiModel || 'gpt-4o-mini',
      ffmpegPath: saved.ffmpegPath || ''
    };
  } catch {
    return {
      geminiKey: '',
      geminiModel: 'gemini-2.5-flash',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiKey: '',
      openaiModel: 'gpt-4o-mini',
      ffmpegPath: ''
    };
  }
}

function saveSettings() {
  localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(state.settings));
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  els.toastStack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadFile(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tabName}`));
}

function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }

function getSelectedClip() {
  return state.clips.find((c) => c.id === state.selectedClipId) || null;
}

function getEffectiveDuration() {
  return Math.max(state.duration || 0, getTranscriptDuration(state.segments) || 0, 0);
}

function scoreClass(score) {
  if (score >= 82) return 'high';
  if (score >= 65) return 'mid';
  return '';
}

/* ---------- Capabilities & Health ---------- */
async function refreshCapabilities() {
  try {
    const q = state.settings.ffmpegPath ? `?ffmpegPath=${encodeURIComponent(state.settings.ffmpegPath)}` : '';
    const resp = await fetch(`/api/health${q}`);
    const caps = await resp.json();
    state.capabilities = caps;
    if (caps.ffmpeg?.available) {
      els.badgeFfmpeg.textContent = 'FFmpeg Ready';
      els.badgeFfmpeg.className = 'status-pill';
      els.btnFfmpegCutClip.classList.remove('hidden');
    } else {
      els.badgeFfmpeg.textContent = 'FFmpeg Not Found';
      els.badgeFfmpeg.className = 'status-pill muted';
      els.btnFfmpegCutClip.classList.add('hidden');
    }
    updateProviderBadge();
  } catch {
    els.badgeFfmpeg.textContent = 'Offline Mode';
    els.badgeFfmpeg.className = 'status-pill warn';
  }
}

function updateProviderBadge() {
  const prov = els.providerSelect.value;
  if (prov === 'local') {
    els.badgeEngine.textContent = 'Local AI Ready';
    els.badgeEngine.className = 'status-pill';
    els.providerHint.textContent = 'Scores hooks, value, emotion, pacing, audio peaks & topic matches completely offline.';
  } else if (prov === 'gemini') {
    const hasKey = Boolean(state.settings.geminiKey || state.capabilities?.envKeys?.gemini);
    els.badgeEngine.textContent = hasKey ? 'Gemini Connected' : 'Gemini Key Needed';
    els.badgeEngine.className = hasKey ? 'status-pill' : 'status-pill warn';
    els.providerHint.textContent = hasKey
      ? `Using ${state.settings.geminiModel} with overlapping chunk analysis for multi-hour videos.`
      : 'Add your Gemini API key in Settings (or GEMINI_API_KEY in .env).';
  } else {
    const base = state.settings.openaiBaseUrl || 'https://api.openai.com/v1';
    const isLocal = /localhost|127\.0\.0\.1/i.test(base);
    const hasKey = isLocal || Boolean(state.settings.openaiKey || state.capabilities?.envKeys?.openai || state.capabilities?.envKeys?.groq);
    els.badgeEngine.textContent = hasKey ? (isLocal ? 'Ollama Local LLM' : 'LLM Connected') : 'API Key Needed';
    els.badgeEngine.className = hasKey ? 'status-pill' : 'status-pill warn';
    els.providerHint.textContent = `Calls ${base} (${state.settings.openaiModel}) with smart transcript chunking.`;
  }
}

/* ---------- Media Loading ---------- */
function showStage() {
  els.emptyStage.classList.add('hidden');
  els.viewportWrap.classList.remove('hidden');
  els.transportBar.classList.remove('hidden');
  els.timelineCard.classList.remove('hidden');
}

function loadVideoFile(file) {
  if (!file) return;
  pausePlayback();
  if (state.videoObjectUrl) URL.revokeObjectURL(state.videoObjectUrl);
  state.isDemo = false;
  state.videoFile = file;
  state.videoFileName = file.name;
  state.videoObjectUrl = URL.createObjectURL(file);
  state.audioEnergy = null;
  els.signalStatus.textContent = '';

  const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
  state.projectName = baseName;
  els.projectTitleInput.value = baseName;
  $('exportVideoName').value = file.name;

  els.videoEl.src = state.videoObjectUrl;
  els.videoEl.classList.remove('hidden');
  els.demoCanvas.classList.add('hidden');
  els.btnScanAudio.disabled = false;
  els.btnAnalyzeGeminiVideo.disabled = false;
  els.btnTranscribeWhisper.classList.remove('hidden');

  showStage();
  toast(`Loaded "${file.name}" locally (streams directly from disk)`, 'ok');
}

async function loadTranscriptFile(file) {
  if (!file) return;
  const text = await file.text();
  applyTranscriptText(text, file.name);
}

function applyTranscriptText(text, label = 'transcript') {
  const segs = parseTranscript(text, { duration: state.duration || 0 });
  if (!segs.length) {
    toast('Could not parse any spoken lines from that text.', 'err');
    return;
  }
  state.segments = segs;
  const txDur = getTranscriptDuration(segs);
  if (!state.duration || (!state.videoFile && txDur > state.duration)) {
    state.duration = txDur;
  }
  if (!state.videoFile && !state.isDemo) {
    state.isDemo = true;
    els.videoEl.classList.add('hidden');
    els.demoCanvas.classList.remove('hidden');
    showStage();
    renderDemoFrame();
  }
  renderTranscript();
  renderTimeline();
  toast(`Loaded ${segs.length} transcript lines from ${label}`, 'ok');
}

function loadDemoProject() {
  pausePlayback();
  if (state.videoObjectUrl) {
    URL.revokeObjectURL(state.videoObjectUrl);
    state.videoObjectUrl = null;
  }
  state.videoFile = null;
  state.isDemo = true;
  state.projectId = DEMO_PROJECT.id;
  state.projectName = DEMO_PROJECT.name;
  state.duration = DEMO_PROJECT.duration;
  state.segments = structuredClone(DEMO_PROJECT.segments);
  state.currentTime = 58;
  state.audioEnergy = null;

  els.projectTitleInput.value = state.projectName;
  els.videoEl.pause();
  els.videoEl.removeAttribute('src');
  els.videoEl.classList.add('hidden');
  els.demoCanvas.classList.remove('hidden');
  els.btnScanAudio.disabled = true;
  els.btnAnalyzeGeminiVideo.disabled = true;
  els.btnTranscribeWhisper.classList.add('hidden');
  els.signalStatus.textContent = '';

  showStage();
  renderTranscript();

  // Immediately run smart local clip finder on the 92-min demo
  const result = findClipsHeuristic(state.segments, {
    duration: state.duration,
    minDuration: Number(els.minDurationInput.value) || 25,
    maxDuration: Number(els.maxDurationInput.value) || 75,
    maxClips: 8,
    style: els.styleSelect.value
  });
  state.clips = result.clips;
  state.energyCurve = result.energyCurve;
  if (state.clips.length) selectClip(state.clips[0].id, { seek: true });
  renderClips();
  renderTimeline();
  renderDemoFrame();
  switchTab('clips');
  toast(`Found ${state.clips.length} standout clips across 92 minutes!`, 'ok');
}

/* ---------- Playback Engine (Video or Demo Canvas) ---------- */
function getCurrentSegment(t) {
  return state.segments.find((s) => t >= s.start && t <= s.end) || null;
}

function updatePlaybackUI() {
  const dur = getEffectiveDuration();
  els.timecodeReadout.textContent = `${formatTime(state.currentTime)} / ${formatTime(dur)}`;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (state.currentTime / dur) * 100)) : 0;
  els.playhead.style.left = `${pct}%`;

  els.playIcon.classList.toggle('hidden', state.isPlaying);
  els.pauseIcon.classList.toggle('hidden', !state.isPlaying);

  // Active clip pill & loop check
  const sel = getSelectedClip();
  if (sel && state.currentTime >= sel.start - 0.1 && state.currentTime <= sel.end + 0.1) {
    els.activeClipPill.textContent = `CLIP · ${sel.score}/99 · ${formatTime(sel.end - sel.start)}`;
    els.activeClipPill.classList.remove('hidden');
  } else {
    els.activeClipPill.classList.add('hidden');
  }

  // Live captions
  const seg = getCurrentSegment(state.currentTime);
  if (state.showCaptions && seg) {
    els.captionOverlay.innerHTML = `<span>${escapeHtml(seg.text)}</span>`;
  } else {
    els.captionOverlay.innerHTML = '';
  }

  // Highlight active transcript line
  document.querySelectorAll('.tx-row.active').forEach((el) => el.classList.remove('active'));
  if (seg) {
    const idx = state.segments.indexOf(seg);
    const row = document.querySelector(`.tx-row[data-idx="${idx}"]`);
    if (row) row.classList.add('active');
  }

  if (state.isDemo) renderDemoFrame();
}

function renderDemoFrame() {
  const canvas = els.demoCanvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const t = state.currentTime;
  const seg = getCurrentSegment(t);

  // Dark studio gradient background
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#0f1222');
  grad.addColorStop(0.55, '#191d36');
  grad.addColorStop(1, '#0b0e18');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle ambient glow
  const glow = ctx.createRadialGradient(w * 0.5, h * 0.42, 40, w * 0.5, h * 0.42, 420);
  glow.addColorStop(0, state.isPlaying ? 'rgba(124, 92, 255, 0.28)' : 'rgba(124, 92, 255, 0.14)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Top studio label
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = '600 18px Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('DEMO STUDIO PREVIEW  ·  92-MIN PODCAST', 44, 52);

  // Speaker badge
  const speaker = seg?.speaker || 'Host';
  ctx.fillStyle = speaker === 'Maya' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(124, 92, 255, 0.24)';
  ctx.strokeStyle = speaker === 'Maya' ? '#34d399' : '#a78bfa';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(w / 2 - 110, h * 0.24, 220, 48, 24);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(speaker.toUpperCase(), w / 2, h * 0.24 + 32);

  // Animated audio waveform bars
  const bars = 46;
  const barW = 10;
  const gap = 8;
  const totalW = bars * barW + (bars - 1) * gap;
  const startX = (w - totalW) / 2;
  const centerY = h * 0.48;
  for (let i = 0; i < bars; i++) {
    const wave = Math.abs(Math.sin(t * (state.isPlaying ? 4.2 : 0.8) + i * 0.42)) *
      Math.abs(Math.cos(i * 0.2 + t * 1.1));
    const amp = seg ? (state.isPlaying ? 24 + wave * 120 : 24 + wave * 68) : 12 + wave * 24;
    const hue = speaker === 'Maya' ? `rgba(52, 211, 153, ${0.4 + wave * 0.55})` : `rgba(167, 139, 250, ${0.4 + wave * 0.55})`;
    ctx.fillStyle = hue;
    ctx.beginPath();
    ctx.roundRect(startX + i * (barW + gap), centerY - amp / 2, barW, amp, 5);
    ctx.fill();
  }

  // Timecode watermark
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = '600 18px JetBrains Mono, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${formatTime(t, { forceHours: true })} / ${formatTime(state.duration, { forceHours: true })}`, w - 44, 52);
}

function seekTo(sec) {
  const dur = getEffectiveDuration();
  const clamped = Math.max(0, Math.min(dur || sec, sec));
  state.currentTime = clamped;
  if (!state.isDemo && els.videoEl.src) {
    try { els.videoEl.currentTime = clamped; } catch {}
  }
  updatePlaybackUI();
}

function startPlayback() {
  state.isPlaying = true;
  if (state.isDemo) {
    clearInterval(state.demoTimer);
    let last = performance.now();
    state.demoTimer = setInterval(() => {
      const now = performance.now();
      const dt = ((now - last) / 1000) * (Number(els.speedSelect.value) || 1);
      last = now;
      state.currentTime += dt;
      const sel = getSelectedClip();
      if (state.loopClip && sel && state.currentTime >= sel.end) {
        state.currentTime = sel.start;
      } else if (state.currentTime >= getEffectiveDuration()) {
        state.currentTime = getEffectiveDuration();
        pausePlayback();
      }
      updatePlaybackUI();
    }, 60);
  } else if (els.videoEl.src) {
    els.videoEl.play().catch(() => {});
  }
  updatePlaybackUI();
}

function pausePlayback() {
  state.isPlaying = false;
  clearInterval(state.demoTimer);
  state.demoTimer = null;
  if (!state.isDemo) els.videoEl.pause();
  updatePlaybackUI();
}

function togglePlayback() {
  if (state.isPlaying) pausePlayback();
  else startPlayback();
}

els.videoEl.addEventListener('loadedmetadata', () => {
  state.duration = els.videoEl.duration || 0;
  renderTimeline();
  updatePlaybackUI();
});
els.videoEl.addEventListener('timeupdate', () => {
  if (state.isDemo) return;
  state.currentTime = els.videoEl.currentTime;
  const sel = getSelectedClip();
  if (state.loopClip && state.isPlaying && sel && !state.isRecording && state.currentTime >= sel.end) {
    els.videoEl.currentTime = sel.start;
    state.currentTime = sel.start;
  }
  updatePlaybackUI();
});
els.videoEl.addEventListener('ended', () => {
  state.isPlaying = false;
  updatePlaybackUI();
});

/* ---------- Timeline & Heatmap ---------- */
function renderTimeline() {
  const dur = getEffectiveDuration();
  const track = els.timelineTrack;
  track.style.width = `${state.zoom * 100}%`;
  els.timelineStats.textContent = `${state.clips.length} clip${state.clips.length === 1 ? '' : 's'} · ${formatTime(dur, { forceHours: dur >= 3600 })}`;

  // Ruler ticks
  els.timelineRuler.innerHTML = '';
  if (dur > 0) {
    const tickCount = Math.min(18, Math.max(6, Math.floor(8 * state.zoom)));
    const rawStep = dur / tickCount;
    const niceSteps = [10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800];
    const step = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep / 600) * 600;
    for (let t = 0; t < dur; t += step) {
      const tick = document.createElement('div');
      tick.className = 'ruler-tick';
      tick.style.left = `${(t / dur) * 100}%`;
      tick.textContent = formatTime(t, { forceHours: dur >= 3600 });
      els.timelineRuler.appendChild(tick);
    }
  }

  // Heatmap waveform
  const canvas = els.heatmapCanvas;
  const width = Math.max(600, Math.round(track.clientWidth || 800));
  const height = 36;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);

  const curve = state.audioEnergy?.length ? state.audioEnergy : state.energyCurve;
  if (curve?.length) {
    const barW = width / curve.length;
    curve.forEach((val, i) => {
      const norm = Math.max(0.08, Math.min(1, Number(val) || 0));
      const bh = norm * (height - 4);
      const x = i * barW;
      const y = height - bh;
      ctx.fillStyle = norm >= 0.72
        ? 'rgba(16, 185, 129, 0.75)'
        : norm >= 0.5
          ? 'rgba(124, 92, 255, 0.65)'
          : 'rgba(148, 163, 184, 0.25)';
      ctx.fillRect(x, y, Math.max(1.5, barW - 1), bh);
    });
  }

  // Clips lane
  els.clipsLane.innerHTML = '';
  if (dur <= 0) return;
  state.clips.forEach((clip) => {
    if (clip.status === 'discarded') return;
    const block = document.createElement('div');
    const leftPct = (clip.start / dur) * 100;
    const widthPct = Math.max(0.5, ((clip.end - clip.start) / dur) * 100);
    block.className = `timeline-clip-block ${clip.score >= 82 ? 'high' : ''} ${clip.id === state.selectedClipId ? 'selected' : ''}`;
    block.style.left = `${leftPct}%`;
    block.style.width = `${widthPct}%`;
    block.title = `${clip.title} (${formatTime(clip.start)} → ${formatTime(clip.end)} · ${clip.score}/99)`;
    block.addEventListener('click', (e) => {
      e.stopPropagation();
      selectClip(clip.id, { seek: true, openEditor: false });
    });

    if (clip.id === state.selectedClipId) {
      const hL = document.createElement('div');
      hL.className = 'trim-handle left';
      const hR = document.createElement('div');
      hR.className = 'trim-handle right';
      attachTrimDrag(hL, clip, 'start');
      attachTrimDrag(hR, clip, 'end');
      block.appendChild(hL);
      block.appendChild(hR);
    }
    els.clipsLane.appendChild(block);
  });

  updatePlaybackUI();
}

function attachTrimDrag(handle, clip, edge) {
  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = els.timelineTrack.getBoundingClientRect();
    const dur = getEffectiveDuration();
    const onMove = (ev) => {
      const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const newTime = Number((ratio * dur).toFixed(2));
      if (edge === 'start') {
        clip.start = Math.min(newTime, clip.end - 5);
      } else {
        clip.end = Math.max(newTime, clip.start + 5);
      }
      clip.duration = Number((clip.end - clip.start).toFixed(2));
      clip.startLabel = formatTime(clip.start);
      clip.endLabel = formatTime(clip.end);
      seekTo(edge === 'start' ? clip.start : clip.end);
      renderTimeline();
      renderEditor();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      renderClips();
      renderTranscript();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

els.timelineTrack.addEventListener('click', (e) => {
  const dur = getEffectiveDuration();
  if (dur <= 0) return;
  const rect = els.timelineTrack.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  seekTo(ratio * dur);
});

/* ---------- Transcript Rendering ---------- */
function renderTranscript() {
  const q = state.searchQuery.trim().toLowerCase();
  const sel = getSelectedClip();
  els.transcriptCount.textContent = `${state.segments.length} lines`;
  if (!state.segments.length) {
    els.transcriptList.innerHTML = `<div class="transcript-empty">No transcript loaded yet. Import an <code>.srt</code>, <code>.vtt</code>, <code>.txt</code>, paste a YouTube transcript, or transcribe audio via Whisper / Gemini in the <strong>Find</strong> panel.</div>`;
    return;
  }

  const rows = [];
  state.segments.forEach((seg, idx) => {
    if (q && !seg.text.toLowerCase().includes(q) && !(seg.speaker || '').toLowerCase().includes(q)) return;
    const inClip = sel && seg.end > sel.start && seg.start < sel.end;
    const spk = seg.speaker ? `<span class="tx-speaker">${escapeHtml(seg.speaker)}</span>` : '';
    rows.push(`
      <div class="tx-row ${inClip ? 'in-clip' : ''}" data-idx="${idx}">
        <span class="tx-time">${formatTime(seg.start)}</span>
        <span class="tx-text">${spk}${escapeHtml(seg.text)}</span>
        <span class="tx-quick">
          <button data-set="start" data-idx="${idx}" title="Set selected clip start">In</button>
          <button data-set="end" data-idx="${idx}" title="Set selected clip end">Out</button>
        </span>
      </div>
    `);
  });

  els.transcriptList.innerHTML = rows.length
    ? rows.join('')
    : `<div class="transcript-empty">No lines match "${escapeHtml(state.searchQuery)}".</div>`;

  els.transcriptList.querySelectorAll('.tx-row').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.tx-quick')) return;
      const seg = state.segments[Number(row.dataset.idx)];
      if (seg) seekTo(seg.start);
    });
  });

  els.transcriptList.querySelectorAll('.tx-quick button').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const seg = state.segments[Number(btn.dataset.idx)];
      const selClip = getSelectedClip();
      if (!seg || !selClip) {
        toast('Select a clip first to adjust its boundaries.', 'err');
        return;
      }
      if (btn.dataset.set === 'start') {
        selClip.start = Math.min(seg.start, selClip.end - 5);
      } else {
        selClip.end = Math.max(seg.end, selClip.start + 5);
      }
      selClip.duration = Number((selClip.end - selClip.start).toFixed(2));
      selClip.startLabel = formatTime(selClip.start);
      selClip.endLabel = formatTime(selClip.end);
      renderTimeline();
      renderClips();
      renderEditor();
      renderTranscript();
    });
  });
}

/* ---------- Clips List & Editor ---------- */
function getVisibleClips() {
  let list = [...state.clips];
  if (state.filter === 'starred') list = list.filter((c) => c.status === 'starred');
  else if (state.filter === 'approved') list = list.filter((c) => c.status === 'approved');
  else if (state.filter === 'high') list = list.filter((c) => c.score >= 80 && c.status !== 'discarded');

  if (state.sort === 'score') list.sort((a, b) => b.score - a.score);
  else if (state.sort === 'time') list.sort((a, b) => a.start - b.start);
  else if (state.sort === 'duration') list.sort((a, b) => (a.end - a.start) - (b.end - b.start));
  return list;
}

function renderClips() {
  const activeCount = state.clips.filter((c) => c.status !== 'discarded').length;
  els.clipsTabCount.textContent = String(activeCount);
  const visible = getVisibleClips();

  if (!visible.length) {
    els.clipsList.innerHTML = `<div class="clips-empty">No clips match this filter. Try running <strong>Find Best Clips</strong> or switching the filter to All clips.</div>`;
    return;
  }

  els.clipsList.innerHTML = visible.map((c) => {
    const dur = Math.round(c.end - c.start);
    const statusTag = c.status === 'approved'
      ? '<span class="tag approved">Approved</span>'
      : c.status === 'starred'
        ? '<span class="tag starred">Starred</span>'
        : '';
    return `
      <article class="clip-card ${c.id === state.selectedClipId ? 'selected' : ''} ${c.status === 'discarded' ? 'discarded' : ''}" data-id="${c.id}">
        <div class="clip-card-top">
          <div class="score-badge ${scoreClass(c.score)}">${c.score}</div>
          <div class="clip-card-meta">
            <div class="clip-card-title">${escapeHtml(c.title)}</div>
            <div class="clip-card-sub">
              <span class="mono">${formatTime(c.start)} → ${formatTime(c.end)}</span>
              <span>· ${dur}s</span>
              <span class="tag">${escapeHtml(c.category || 'Clip')}</span>
              ${statusTag}
            </div>
          </div>
        </div>
        <p class="clip-card-reason">${escapeHtml(c.reason || '')}</p>
        <div class="clip-card-actions">
          <div class="left-acts">
            <button class="btn ghost xs" data-act="play" data-id="${c.id}">▶ Preview</button>
            <button class="btn ghost xs" data-act="edit" data-id="${c.id}">Edit</button>
          </div>
          <div class="right-acts">
            <button class="btn ghost xs" data-act="star" data-id="${c.id}" title="Star">${c.status === 'starred' ? '★' : '☆'}</button>
            <button class="btn ghost xs" data-act="approve" data-id="${c.id}" title="Approve">✓</button>
            <button class="btn ghost xs" data-act="discard" data-id="${c.id}" title="Discard">✕</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  els.clipsList.querySelectorAll('.clip-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectClip(card.dataset.id, { seek: true });
    });
  });

  els.clipsList.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      const clip = state.clips.find((x) => x.id === id);
      if (!clip) return;
      if (act === 'play') {
        selectClip(id, { seek: true });
        startPlayback();
      } else if (act === 'edit') {
        selectClip(id, { seek: true, openEditor: true });
      } else if (act === 'star') {
        clip.status = clip.status === 'starred' ? 'new' : 'starred';
        renderClips();
        renderEditor();
      } else if (act === 'approve') {
        clip.status = clip.status === 'approved' ? 'new' : 'approved';
        renderClips();
        renderEditor();
      } else if (act === 'discard') {
        clip.status = clip.status === 'discarded' ? 'new' : 'discarded';
        renderClips();
        renderTimeline();
      }
    });
  });
}

function selectClip(id, { seek = false, openEditor = false } = {}) {
  state.selectedClipId = id;
  const clip = getSelectedClip();
  if (seek && clip) seekTo(clip.start);
  renderClips();
  renderTimeline();
  renderTranscript();
  renderEditor();
  if (openEditor) switchTab('editor');
}

function renderEditor() {
  const clip = getSelectedClip();
  if (!clip) {
    els.editorEmpty.classList.remove('hidden');
    els.editorContent.classList.add('hidden');
    return;
  }
  els.editorEmpty.classList.add('hidden');
  els.editorContent.classList.remove('hidden');

  els.edScore.textContent = String(clip.score);
  els.edScore.className = `score-badge lg ${scoreClass(clip.score)}`;
  els.edTitle.value = clip.title;
  els.edCategory.textContent = clip.category || 'Clip';
  els.edDurationLabel.textContent = `${Math.round(clip.end - clip.start)}s`;
  els.btnEdStar.classList.toggle('active', clip.status === 'starred');
  els.btnEdApprove.classList.toggle('active', clip.status === 'approved');
  els.edStartInput.value = formatTime(clip.start, { forceHours: clip.end >= 3600 });
  els.edEndInput.value = formatTime(clip.end, { forceHours: clip.end >= 3600 });
  els.edReason.textContent = clip.reason || '';
  els.edCaption.value = clip.caption || '';
  els.edHashtags.innerHTML = (clip.hashtags || []).map((t) => `<span>${escapeHtml(t)}</span>`).join('');

  const b = clip.breakdown || { hook: clip.score, value: clip.score, emotion: clip.score, retention: clip.score, clarity: clip.score };
  const rows = [
    ['Hook', b.hook],
    ['Value', b.value],
    ['Emotion', b.emotion],
    ['Retention', b.retention],
    ['Clarity', b.clarity]
  ];
  els.breakdownBars.innerHTML = rows.map(([label, val]) => `
    <div class="breakdown-row">
      <span class="muted">${label}</span>
      <div class="bar-track"><div class="bar-fill ${val >= 80 ? 'high' : ''}" style="width:${Math.max(4, Math.min(100, val))}%"></div></div>
      <span class="mono small">${val}</span>
    </div>
  `).join('');
}

/* ---------- AI Clip Finding ---------- */
async function runFindClips() {
  if (!state.segments.length) {
    toast('Load or paste a transcript first — or click "Gemini Watch Video" to analyze raw video directly.', 'err');
    return;
  }
  const provider = els.providerSelect.value;
  const payload = {
    provider,
    segments: state.segments,
    duration: getEffectiveDuration(),
    minDuration: Math.max(10, Number(els.minDurationInput.value) || 25),
    maxDuration: Math.max(15, Number(els.maxDurationInput.value) || 75),
    maxClips: Math.max(1, Number(els.maxClipsInput.value) || 10),
    style: els.styleSelect.value,
    topic: els.topicInput.value.trim(),
    customPrompt: els.customPromptInput.value.trim(),
    audioEnergy: state.audioEnergy
  };

  if (provider === 'gemini') {
    payload.apiKey = state.settings.geminiKey || undefined;
    payload.model = state.settings.geminiModel || 'gemini-2.5-flash';
  } else if (provider === 'openai') {
    payload.baseUrl = state.settings.openaiBaseUrl || 'https://api.openai.com/v1';
    payload.apiKey = state.settings.openaiKey || undefined;
    payload.model = state.settings.openaiModel || 'gpt-4o-mini';
  }

  els.btnFindClips.disabled = true;
  els.findProgress.classList.remove('hidden');
  els.findProgressText.textContent = provider === 'local'
    ? 'Scoring hooks, energy & pacing across transcript…'
    : `Analyzing transcript with ${provider.toUpperCase()}…`;

  try {
    const resp = await fetch('/api/analyze/transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Clip finding failed');

    state.clips = data.clips || [];
    state.energyCurve = data.energyCurve || state.energyCurve;
    if (state.clips.length) selectClip(state.clips[0].id, { seek: true });
    renderClips();
    renderTimeline();
    switchTab('clips');
    toast(
      data.fallbackUsed
        ? `AI returned no matches; showed ${state.clips.length} local highlights instead.`
        : `Found ${state.clips.length} top clips via ${data.provider}!`,
      'ok'
    );
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    els.btnFindClips.disabled = false;
    els.findProgress.classList.add('hidden');
  }
}

/* ---------- Browser Audio Peak Scanner ---------- */
async function scanAudioPeaks() {
  if (!state.videoFile) {
    toast('Load a local video or audio file first.', 'err');
    return;
  }
  if (state.videoFile.size > 180 * 1024 * 1024) {
    els.signalStatus.textContent = 'File >180 MB — skipped full decode to protect RAM. Transcript scoring works at full speed!';
    toast('File is large (>180 MB); skipping browser audio decode to keep memory fast.', 'err');
    return;
  }
  els.btnScanAudio.disabled = true;
  els.signalStatus.textContent = 'Decoding audio waveform locally…';
  try {
    const buf = await state.videoFile.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(buf);
    const channel = decoded.getChannelData(0);
    const bins = 120;
    const block = Math.floor(channel.length / bins);
    const rms = [];
    let maxVal = 0.0001;
    for (let i = 0; i < bins; i++) {
      let sum = 0;
      const start = i * block;
      const step = Math.max(1, Math.floor(block / 2000));
      let count = 0;
      for (let j = start; j < Math.min(channel.length, start + block); j += step) {
        const v = channel[j];
        sum += v * v;
        count++;
      }
      const val = Math.sqrt(sum / Math.max(1, count));
      if (val > maxVal) maxVal = val;
      rms.push(val);
    }
    await ctx.close();
    state.audioEnergy = rms.map((v) => Number(Math.min(1, v / maxVal).toFixed(3)));
    renderTimeline();
    els.signalStatus.textContent = `Audio heatmap ready (${bins} bins). Re-run Find Clips to apply energy boost!`;
    toast('Audio energy peaks mapped to timeline!', 'ok');
  } catch (err) {
    els.signalStatus.textContent = '';
    toast(`Audio scan failed: ${err.message}`, 'err');
  } finally {
    els.btnScanAudio.disabled = false;
  }
}

/* ---------- Gemini Multimodal Video Analysis ---------- */
async function analyzeVideoWithGemini() {
  if (!state.videoFile) return;
  const apiKey = state.settings.geminiKey || '';
  els.btnAnalyzeGeminiVideo.disabled = true;
  els.findProgress.classList.remove('hidden');
  els.findProgressText.textContent = 'Uploading media to Gemini Files API & watching…';

  try {
    const q = new URLSearchParams({
      model: state.settings.geminiModel || 'gemini-2.5-flash',
      minDuration: els.minDurationInput.value || '25',
      maxDuration: els.maxDurationInput.value || '75',
      maxClips: els.maxClipsInput.value || '8',
      style: els.styleSelect.value,
      topic: els.topicInput.value.trim()
    });
    const resp = await fetch(`/api/analyze/video?${q}`, {
      method: 'POST',
      headers: {
        'Content-Type': state.videoFile.type || 'video/mp4',
        'X-File-Name': encodeURIComponent(state.videoFile.name),
        ...(apiKey ? { 'X-Api-Key': apiKey } : {})
      },
      body: state.videoFile
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Gemini video analysis failed');
    state.clips = data.clips || [];
    if (data.segments?.length && !state.segments.length) {
      state.segments = data.segments;
      renderTranscript();
    }
    if (state.clips.length) selectClip(state.clips[0].id, { seek: true });
    renderClips();
    renderTimeline();
    switchTab('clips');
    toast(`Gemini watched your media and found ${state.clips.length} clips!`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    els.btnAnalyzeGeminiVideo.disabled = false;
    els.findProgress.classList.add('hidden');
  }
}

/* ---------- Whisper Transcription ---------- */
async function transcribeWithWhisper() {
  if (!state.videoFile) return;
  if (state.videoFile.size > 26 * 1024 * 1024) {
    toast('Whisper API accepts files under 25 MB. Extract audio first or upload an SRT/VTT transcript.', 'err');
    return;
  }
  const useGroq = /groq\.com/i.test(state.settings.openaiBaseUrl) || state.settings.openaiKey.startsWith('gsk_') || state.capabilities?.envKeys?.groq;
  const provider = useGroq ? 'groq' : 'openai';
  els.btnTranscribeWhisper.disabled = true;
  els.findProgress.classList.remove('hidden');
  els.findProgressText.textContent = `Transcribing via ${provider.toUpperCase()} Whisper…`;
  try {
    const resp = await fetch(`/api/transcribe?provider=${provider}`, {
      method: 'POST',
      headers: {
        'Content-Type': state.videoFile.type || 'audio/mpeg',
        'X-File-Name': encodeURIComponent(state.videoFile.name),
        ...(state.settings.openaiKey ? { 'X-Api-Key': state.settings.openaiKey } : {})
      },
      body: state.videoFile
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Transcription failed');
    state.segments = data.segments || [];
    if (data.duration && !state.duration) state.duration = data.duration;
    renderTranscript();
    renderTimeline();
    toast(`Transcribed ${state.segments.length} lines with Whisper!`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    els.btnTranscribeWhisper.disabled = false;
    els.findProgress.classList.add('hidden');
  }
}

/* ---------- Browser Clip Exporter (Real-Time Canvas Record w/ 9:16 + CC) ---------- */
async function recordSelectedClip() {
  const clip = getSelectedClip();
  if (!clip) return;
  if (state.isDemo) {
    toast('Load a real video file to export video clips, or use Export Pack → FFmpeg Script / EDL.', 'err');
    return;
  }
  if (!('MediaRecorder' in window)) {
    toast('Your browser does not support MediaRecorder. Use Copy FFmpeg Cmd instead.', 'err');
    return;
  }

  const video = els.videoEl;
  const ratio = state.aspectRatio;
  const outW = ratio === '9-16' ? 720 : ratio === '1-1' ? 720 : 1280;
  const outH = ratio === '9-16' ? 1280 : ratio === '1-1' ? 720 : 720;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');

  // Capture video + audio tracks
  const stream = canvas.captureStream(30);
  const vidStream = video.captureStream ? video.captureStream() : (video.mozCaptureStream ? video.mozCaptureStream() : null);
  if (vidStream) {
    vidStream.getAudioTracks().forEach((t) => stream.addTrack(t));
  }

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_500_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };

  state.isRecording = true;
  els.recordingIndicator.classList.remove('hidden');
  els.recProgress.textContent = '0%';
  const prevRate = video.playbackRate;
  video.playbackRate = 1;
  video.currentTime = clip.start;
  await new Promise((r) => { video.onseeked = r; });

  const drawFrame = () => {
    if (!state.isRecording) return;
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const targetAspect = outW / outH;
    const srcAspect = vw / vh;
    let sx = 0, sy = 0, sw = vw, sh = vh;
    if (srcAspect > targetAspect) {
      sw = vh * targetAspect;
      sx = (vw - sw) * (state.cropPan / 100);
    } else {
      sh = vw / targetAspect;
      sy = (vh - sh) * 0.5;
    }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);

    // Optional burned-in caption
    if (state.showCaptions) {
      const seg = getCurrentSegment(video.currentTime);
      if (seg?.text) {
        const fontSize = Math.round(outH * 0.036);
        ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        const maxWidth = outW * 0.86;
        const words = seg.text.split(/\s+/);
        const lines = [];
        let line = '';
        for (const w of words) {
          const test = line ? `${line} ${w}` : w;
          if (ctx.measureText(test).width > maxWidth && line) {
            lines.push(line);
            line = w;
          } else line = test;
        }
        if (line) lines.push(line);
        const baseY = outH * 0.84 - (lines.length - 1) * fontSize * 1.25;
        lines.slice(-3).forEach((l, i) => {
          const y = baseY + i * fontSize * 1.25;
          const tw = ctx.measureText(l).width;
          ctx.fillStyle = 'rgba(8,10,15,0.68)';
          ctx.fillRect((outW - tw) / 2 - 12, y - fontSize * 0.88, tw + 24, fontSize * 1.2);
          ctx.fillStyle = '#fff';
          ctx.fillText(l, outW / 2, y);
        });
      }
    }

    const pct = Math.min(100, Math.round(((video.currentTime - clip.start) / Math.max(1, clip.end - clip.start)) * 100));
    els.recProgress.textContent = `${pct}%`;

    if (video.currentTime >= clip.end || video.ended) {
      state.isRecording = false;
      recorder.stop();
      video.pause();
      video.playbackRate = prevRate;
      els.recordingIndicator.classList.add('hidden');
      return;
    }
    requestAnimationFrame(drawFrame);
  };

  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: 'video/webm' });
    downloadFile(blob, `${slugify(clip.title)}_${ratio}.webm`, 'video/webm');
    toast('Clip exported as .webm!', 'ok');
  };

  recorder.start(250);
  await video.play();
  requestAnimationFrame(drawFrame);
  toast(`Recording "${clip.title}" in real time (${Math.round(clip.end - clip.start)}s)…`);
}

/* ---------- Projects Persistence ---------- */
async function saveCurrentProject() {
  const payload = {
    id: state.projectId || undefined,
    name: els.projectTitleInput.value.trim() || state.projectName,
    duration: getEffectiveDuration(),
    segments: state.segments,
    clips: state.clips,
    energyCurve: state.energyCurve
  };
  try {
    const resp = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Save failed');
    state.projectId = data.id;
    toast('Project saved to data/projects!', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function openProjectsModal() {
  openModal('projectsModal');
  const box = $('projectsList');
  box.innerHTML = '<div class="muted small">Loading saved projects…</div>';
  try {
    const resp = await fetch('/api/projects');
    const { projects } = await resp.json();
    if (!projects?.length) {
      box.innerHTML = '<div class="clips-empty">No saved projects yet. Click <strong>Save</strong> in the top bar anytime.</div>';
      return;
    }
    box.innerHTML = projects.map((p) => `
      <div class="project-item">
        <div>
          <strong>${escapeHtml(p.name)}</strong>
          <span>${p.clipCount} clips · ${p.segmentCount} lines · ${formatTime(p.duration || 0)}</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn secondary xs" data-open="${p.id}">Open</button>
          <button class="btn ghost xs danger-text" data-del="${p.id}">Delete</button>
        </div>
      </div>
    `).join('');

    box.querySelectorAll('button[data-open]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await fetch(`/api/projects/${b.dataset.open}`);
        const { project } = await r.json();
        if (!project) return;
        state.projectId = project.id;
        state.projectName = project.name;
        state.duration = project.duration || 0;
        state.segments = project.segments || [];
        state.clips = project.clips || [];
        state.energyCurve = project.energyCurve || [];
        state.isDemo = !state.videoFile;
        els.projectTitleInput.value = state.projectName;
        if (state.isDemo) {
          els.videoEl.classList.add('hidden');
          els.demoCanvas.classList.remove('hidden');
        }
        showStage();
        renderTranscript();
        renderClips();
        renderTimeline();
        if (state.clips.length) selectClip(state.clips[0].id, { seek: true });
        closeModal('projectsModal');
        switchTab('clips');
        toast(`Opened "${project.name}"`, 'ok');
      });
    });

    box.querySelectorAll('button[data-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        await fetch(`/api/projects/${b.dataset.del}`, { method: 'DELETE' });
        openProjectsModal();
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="muted small">${escapeHtml(err.message)}</div>`;
  }
}

/* ---------- Event Wiring ---------- */
function wireEvents() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Modals close
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) bd.classList.add('hidden');
    });
  });

  // File pickers
  const triggerVideo = () => els.videoFileInput.click();
  const triggerTx = () => els.transcriptFileInput.click();
  $('btnLoadVideo').addEventListener('click', triggerVideo);
  $('btnPickVideoEmpty').addEventListener('click', triggerVideo);
  $('btnPickTranscriptEmpty').addEventListener('click', triggerTx);
  $('btnUploadTranscript').addEventListener('click', triggerTx);
  $('btnLoadDemo').addEventListener('click', loadDemoProject);

  els.videoFileInput.addEventListener('change', (e) => loadVideoFile(e.target.files?.[0]));
  els.transcriptFileInput.addEventListener('change', (e) => loadTranscriptFile(e.target.files?.[0]));

  // Drag and drop on stage
  ['dragenter', 'dragover'].forEach((ev) => {
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.remove('drag-over');
    });
  });
  els.dropzone.addEventListener('drop', (e) => {
    const files = Array.from(e.dataTransfer?.files || []);
    for (const f of files) {
      if (/\.(srt|vtt|txt|json)$/i.test(f.name)) loadTranscriptFile(f);
      else if (f.type.startsWith('video/') || f.type.startsWith('audio/') || /\.(mp4|mov|mkv|webm|mp3|wav|m4a)$/i.test(f.name)) loadVideoFile(f);
    }
  });

  // Paste transcript
  $('btnPasteTranscript').addEventListener('click', () => openModal('pasteModal'));
  $('btnApplyPastedTranscript').addEventListener('click', () => {
    applyTranscriptText($('pasteTranscriptTextarea').value, 'pasted text');
    closeModal('pasteModal');
  });

  // Topbar actions
  els.projectTitleInput.addEventListener('input', () => { state.projectName = els.projectTitleInput.value; });
  $('btnSaveProject').addEventListener('click', saveCurrentProject);
  $('btnProjects').addEventListener('click', openProjectsModal);
  $('btnOpenExportPack').addEventListener('click', () => openModal('exportModal'));
  $('btnSettings').addEventListener('click', () => {
    $('setGeminiKey').value = state.settings.geminiKey;
    $('setGeminiModel').value = state.settings.geminiModel;
    $('setOpenaiBaseUrl').value = state.settings.openaiBaseUrl;
    $('setOpenaiKey').value = state.settings.openaiKey;
    $('setOpenaiModel').value = state.settings.openaiModel;
    $('setFfmpegPath').value = state.settings.ffmpegPath;
    openModal('settingsModal');
  });
  $('btnSaveSettings').addEventListener('click', () => {
    state.settings = {
      geminiKey: $('setGeminiKey').value.trim(),
      geminiModel: $('setGeminiModel').value.trim() || 'gemini-2.5-flash',
      openaiBaseUrl: $('setOpenaiBaseUrl').value.trim() || 'https://api.openai.com/v1',
      openaiKey: $('setOpenaiKey').value.trim(),
      openaiModel: $('setOpenaiModel').value.trim() || 'gpt-4o-mini',
      ffmpegPath: $('setFfmpegPath').value.trim()
    };
    saveSettings();
    updateProviderBadge();
    refreshCapabilities();
    closeModal('settingsModal');
    toast('Settings saved locally.', 'ok');
  });

  // Transport controls
  $('btnPlayPause').addEventListener('click', togglePlayback);
  $('btnSkipBack').addEventListener('click', () => seekTo(state.currentTime - 5));
  $('btnSkipFwd').addEventListener('click', () => seekTo(state.currentTime + 5));
  $('btnPrevClip').addEventListener('click', () => jumpClip(-1));
  $('btnNextClip').addEventListener('click', () => jumpClip(1));
  els.speedSelect.addEventListener('change', () => {
    els.videoEl.playbackRate = Number(els.speedSelect.value) || 1;
  });
  els.btnCaptionsToggle.addEventListener('click', () => {
    state.showCaptions = !state.showCaptions;
    els.btnCaptionsToggle.classList.toggle('active', state.showCaptions);
    updatePlaybackUI();
  });
  els.btnLoopClip.addEventListener('click', () => {
    state.loopClip = !state.loopClip;
    els.btnLoopClip.classList.toggle('active', state.loopClip);
  });

  // Aspect ratio switcher & crop pan
  document.querySelectorAll('#aspectToggle button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#aspectToggle button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.aspectRatio = btn.dataset.ratio;
      els.aspectFrame.className = `aspect-frame ratio-${state.aspectRatio}`;
      els.cropSliderWrap.classList.toggle('hidden', state.aspectRatio === '16-9');
    });
  });
  els.cropPanSlider.addEventListener('input', () => {
    state.cropPan = Number(els.cropPanSlider.value);
    els.videoEl.style.objectPosition = `${state.cropPan}% 50%`;
  });

  // Timeline tools
  document.querySelectorAll('#zoomToggle button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#zoomToggle button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.zoom = Number(btn.dataset.zoom) || 1;
      renderTimeline();
    });
  });
  $('btnSetIn').addEventListener('click', () => setBoundaryToPlayhead('start'));
  $('btnSetOut').addEventListener('click', () => setBoundaryToPlayhead('end'));

  // Transcript search
  els.transcriptSearch.addEventListener('input', () => {
    state.searchQuery = els.transcriptSearch.value;
    renderTranscript();
  });

  // Find tab controls
  els.providerSelect.addEventListener('change', updateProviderBadge);
  document.querySelectorAll('#durationPresets button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#durationPresets button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      els.minDurationInput.value = btn.dataset.min;
      els.maxDurationInput.value = btn.dataset.max;
    });
  });
  els.btnFindClips.addEventListener('click', runFindClips);
  els.btnScanAudio.addEventListener('click', scanAudioPeaks);
  els.btnAnalyzeGeminiVideo.addEventListener('click', analyzeVideoWithGemini);
  els.btnTranscribeWhisper.addEventListener('click', transcribeWithWhisper);

  // Clips toolbar
  els.clipFilterSelect.addEventListener('change', () => { state.filter = els.clipFilterSelect.value; renderClips(); });
  els.clipSortSelect.addEventListener('change', () => { state.sort = els.clipSortSelect.value; renderClips(); });
  $('btnAddManualClip').addEventListener('click', () => {
    const start = Math.max(0, state.currentTime);
    const dur = getEffectiveDuration();
    const end = Math.min(dur || start + 45, start + 45);
    const clip = {
      id: `clip-manual-${Date.now().toString(36)}`,
      title: `Manual Clip (${formatTime(start)})`,
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      duration: Number((end - start).toFixed(2)),
      score: 75,
      breakdown: { hook: 75, value: 75, emotion: 75, retention: 75, clarity: 75 },
      category: 'Manual',
      reason: 'Manually marked by creator.',
      caption: '',
      hashtags: ['#shorts', '#clips'],
      status: 'starred'
    };
    state.clips.unshift(clip);
    selectClip(clip.id, { seek: false, openEditor: true });
    toast('Added manual 45s clip at playhead.', 'ok');
  });

  // Editor controls
  els.edTitle.addEventListener('input', () => {
    const c = getSelectedClip();
    if (!c) return;
    c.title = els.edTitle.value;
    renderClips();
  });
  els.edCaption.addEventListener('input', () => {
    const c = getSelectedClip();
    if (c) c.caption = els.edCaption.value;
  });
  els.btnEdStar.addEventListener('click', () => {
    const c = getSelectedClip();
    if (!c) return;
    c.status = c.status === 'starred' ? 'new' : 'starred';
    renderClips();
    renderEditor();
  });
  els.btnEdApprove.addEventListener('click', () => {
    const c = getSelectedClip();
    if (!c) return;
    c.status = c.status === 'approved' ? 'new' : 'approved';
    renderClips();
    renderEditor();
  });
  $('btnEdDelete').addEventListener('click', () => {
    const idx = state.clips.findIndex((c) => c.id === state.selectedClipId);
    if (idx === -1) return;
    state.clips.splice(idx, 1);
    state.selectedClipId = state.clips[0]?.id || null;
    renderClips();
    renderTimeline();
    renderEditor();
    toast('Clip removed.');
  });

  const applyTimeInput = (edge, value) => {
    const c = getSelectedClip();
    const parsed = parseTimestampToSeconds(value);
    if (!c || parsed === null) return;
    if (edge === 'start') c.start = Math.max(0, Math.min(parsed, c.end - 3));
    else c.end = Math.max(c.start + 3, Math.min(getEffectiveDuration() || parsed, parsed));
    c.duration = Number((c.end - c.start).toFixed(2));
    renderTimeline();
    renderClips();
    renderEditor();
    renderTranscript();
  };
  els.edStartInput.addEventListener('change', () => applyTimeInput('start', els.edStartInput.value));
  els.edEndInput.addEventListener('change', () => applyTimeInput('end', els.edEndInput.value));

  document.querySelectorAll('[data-nudge]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = getSelectedClip();
      if (!c) return;
      const [edge, deltaStr] = btn.dataset.nudge.split(':');
      const delta = Number(deltaStr);
      if (edge === 'start') c.start = Math.max(0, Math.min(c.end - 3, c.start + delta));
      else c.end = Math.max(c.start + 3, Math.min(getEffectiveDuration() || c.end + delta, c.end + delta));
      c.duration = Number((c.end - c.start).toFixed(2));
      seekTo(edge === 'start' ? c.start : c.end);
      renderTimeline();
      renderClips();
      renderEditor();
    });
  });

  $('btnEdStartNow').addEventListener('click', () => setBoundaryToPlayhead('start'));
  $('btnEdEndNow').addEventListener('click', () => setBoundaryToPlayhead('end'));
  $('btnSnapSentence').addEventListener('click', () => {
    const c = getSelectedClip();
    if (!c || !state.segments.length) return;
    c.start = snapToBoundary(state.segments, c.start, 'start', 12);
    c.end = Math.max(c.start + 5, snapToBoundary(state.segments, c.end, 'end', 12));
    c.duration = Number((c.end - c.start).toFixed(2));
    renderTimeline();
    renderClips();
    renderEditor();
    renderTranscript();
    toast('Snapped clip to clean sentence boundaries!', 'ok');
  });

  $('btnCopyCaption').addEventListener('click', async () => {
    await navigator.clipboard.writeText(els.edCaption.value || '');
    toast('Social caption copied!', 'ok');
  });
  $('btnRecordClip').addEventListener('click', recordSelectedClip);
  $('btnDownloadClipSrt').addEventListener('click', () => {
    const c = getSelectedClip();
    if (!c) return;
    downloadFile(exportClipSrt(state.segments, c.start, c.end), `${slugify(c.title)}.srt`);
    toast('Downloaded clip SRT captions!', 'ok');
  });
  $('btnCopyFfmpegCmd').addEventListener('click', async () => {
    const c = getSelectedClip();
    if (!c) return;
    const cmd = buildFfmpegCommand(c, {
      inputFile: state.videoFileName || 'input.mp4',
      vertical: state.aspectRatio === '9-16'
    });
    await navigator.clipboard.writeText(cmd);
    toast('FFmpeg command copied to clipboard!', 'ok');
  });
  els.btnFfmpegCutClip.addEventListener('click', async () => {
    const c = getSelectedClip();
    if (!c) return;
    const inputPath = prompt('Enter the full disk path to your source video file for FFmpeg lossless cutting:', state.videoFileName || 'C:\\videos\\input.mp4');
    if (!inputPath) return;
    try {
      const resp = await fetch('/api/export/ffmpeg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inputPath,
          start: c.start,
          end: c.end,
          title: c.title,
          vertical: state.aspectRatio === '9-16',
          ffmpegPath: state.settings.ffmpegPath || undefined
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'FFmpeg export failed');
      window.open(data.downloadUrl, '_blank');
      toast('FFmpeg cut complete! Downloading MP4…', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Export Pack modal tiles
  document.querySelectorAll('.export-tile').forEach((tile) => {
    tile.addEventListener('click', () => {
      const fmt = tile.dataset.export;
      const scope = $('exportScopeSelect').value;
      const inputFile = $('exportVideoName').value.trim() || 'input.mp4';
      const vertical = $('exportVerticalCheck').checked;
      let clips = state.clips.filter((c) => c.status !== 'discarded');
      if (scope === 'approved') clips = clips.filter((c) => c.status === 'approved');
      if (scope === 'starred') clips = clips.filter((c) => c.status === 'starred');
      if (!clips.length && fmt !== 'srt') {
        toast('No clips available for this export filter.', 'err');
        return;
      }
      const base = slugify(state.projectName || 'clips', 28);
      if (fmt === 'ps1') downloadFile(exportPowerShellScript(clips, { inputFile, vertical }), `${base}_export.ps1`);
      else if (fmt === 'sh') downloadFile(exportBashScript(clips, { inputFile, vertical }), `${base}_export.sh`);
      else if (fmt === 'edl') downloadFile(exportEdl(clips, { title: state.projectName }), `${base}.edl`);
      else if (fmt === 'csv') downloadFile(exportCsv(clips), `${base}_clips.csv`, 'text/csv;charset=utf-8');
      else if (fmt === 'json') downloadFile(JSON.stringify({ project: state.projectName, duration: getEffectiveDuration(), clips }, null, 2), `${base}_clips.json`, 'application/json');
      else if (fmt === 'srt') downloadFile(exportClipSrt(state.segments, 0, getEffectiveDuration() || 999999), `${base}_full.srt`);
      toast(`Downloaded ${fmt.toUpperCase()} export pack!`, 'ok');
    });
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlayback(); }
    else if (e.key === 'j' || e.key === 'J') seekTo(state.currentTime - 5);
    else if (e.key === 'l' || e.key === 'L') seekTo(state.currentTime + 5);
    else if (e.key === 'i' || e.key === 'I') setBoundaryToPlayhead('start');
    else if (e.key === 'o' || e.key === 'O') setBoundaryToPlayhead('end');
    else if (e.key === '[') jumpClip(-1);
    else if (e.key === ']') jumpClip(1);
  });

  window.addEventListener('resize', () => {
    if (!els.timelineCard.classList.contains('hidden')) renderTimeline();
  });
}

function setBoundaryToPlayhead(edge) {
  const c = getSelectedClip();
  if (!c) return;
  if (edge === 'start') c.start = Math.max(0, Math.min(state.currentTime, c.end - 3));
  else c.end = Math.max(c.start + 3, state.currentTime);
  c.duration = Number((c.end - c.start).toFixed(2));
  renderTimeline();
  renderClips();
  renderEditor();
  renderTranscript();
  toast(`Set clip ${edge} to ${formatTime(state.currentTime)}`);
}

function jumpClip(dir) {
  const list = getVisibleClips();
  if (!list.length) return;
  const idx = list.findIndex((c) => c.id === state.selectedClipId);
  const next = list[(idx + dir + list.length) % list.length];
  if (next) selectClip(next.id, { seek: true });
}

/* ---------- Boot ---------- */
wireEvents();
refreshCapabilities();
