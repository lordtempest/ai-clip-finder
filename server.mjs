import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  chunkTranscript,
  formatTime,
  getTranscriptDuration,
  parseTimestampToSeconds,
  parseTranscript,
  transcriptToText
} from './lib/transcript.mjs';
import { findClipsHeuristic } from './lib/clip-scorer.mjs';
import { slugify } from './lib/exporters.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIB_DIR = path.join(__dirname, 'lib');
const DATA_DIR = path.join(__dirname, 'data', 'projects');
const EXPORT_DIR = path.join(__dirname, 'data', 'exports');

// Lightweight .env loader (no external dependency)
async function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  try {
    const raw = await fsp.readFile(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {
    // No .env file — totally fine
  }
}

await loadEnvFile();
await fsp.mkdir(DATA_DIR, { recursive: true });
await fsp.mkdir(EXPORT_DIR, { recursive: true });

const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8'
};

function probeBinary(cmd, args = ['-version']) {
  return new Promise((resolve) => {
    try {
      const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '';
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        resolve({ available: false, path: cmd });
      }, 3000);
      proc.stdout.on('data', (d) => { out += d.toString(); });
      proc.stderr.on('data', (d) => { out += d.toString(); });
      proc.on('error', () => {
        clearTimeout(timer);
        resolve({ available: false, path: cmd });
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        const firstLine = out.split(/\r?\n/).find(Boolean) || '';
        resolve({ available: code === 0, path: cmd, version: firstLine.slice(0, 80) });
      });
    } catch {
      resolve({ available: false, path: cmd });
    }
  });
}

async function getCapabilities(customFfmpegPath) {
  const ffmpegCmd = customFfmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
  const [ffmpeg, ffprobe, ytdlp] = await Promise.all([
    probeBinary(ffmpegCmd, ['-version']),
    probeBinary('ffprobe', ['-version']),
    probeBinary('yt-dlp', ['--version'])
  ]);
  return {
    nodeVersion: process.version,
    ffmpeg,
    ffprobe,
    ytdlp,
    envKeys: {
      gemini: Boolean(process.env.GEMINI_API_KEY),
      openai: Boolean(process.env.OPENAI_API_KEY),
      groq: Boolean(process.env.GROQ_API_KEY)
    },
    defaults: {
      geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      openaiBaseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini'
    }
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const str = Buffer.concat(chunks).toString('utf8');
        resolve(str ? JSON.parse(str) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function buildClipPrompt({ transcriptText, chunkStart, chunkEnd, minDuration, maxDuration, maxClips, style, topic, customPrompt }) {
  const styleDesc = {
    viral: 'high-retention short-form viral hooks (TikTok / Reels / Shorts): strong opening hook, surprising contrast, emotional spike, clean payoff',
    educational: 'clear actionable frameworks, step-by-step advice, memorable mental models, concrete numbers/examples',
    podcast: 'best standalone podcast moments: laughs, revelations, quotable insights, engaging mini-stories',
    storytelling: 'compelling mini-narratives with a clear setup, tension/turning point, and resolution',
    debate: 'sharp opinions, contrarian takes, productive disagreements, spicy hooks'
  }[style] || 'high-value standalone highlight clips';

  return `You are an elite short-form video editor and viral producer analyzing a segment of a long video.
Segment range: ${formatTime(chunkStart, { forceHours: true })} to ${formatTime(chunkEnd, { forceHours: true })}.

GOAL: Find up to ${maxClips} of the absolute best standalone clips inside this transcript.
Style focus: ${styleDesc}.
Clip duration: strictly between ${minDuration} and ${maxDuration} seconds.
${topic ? `Priority topic / keywords: ${topic}` : ''}
${customPrompt ? `Extra instruction from creator: ${customPrompt}` : ''}

RULES:
- Every clip MUST start at a clean, punchy opening sentence (never mid-thought or with dangling pronouns).
- Every clip MUST end cleanly on a complete payoff/thought.
- Use exact timestamps present in the transcript (format HH:MM:SS or seconds).
- Clips MUST NOT overlap.
- Return ONLY valid JSON matching this schema:
{
  "clips": [
    {
      "title": "Punchy 5-9 word title",
      "start": 123.5,
      "end": 168.0,
      "score": 88,
      "breakdown": { "hook": 90, "value": 85, "emotion": 82, "retention": 89, "clarity": 91 },
      "category": "Viral Hook | Insight | Story | Hot Take | Framework | Funny | Highlight",
      "hook": "The exact opening hook sentence",
      "reason": "One concise sentence explaining why this clip will perform well",
      "caption": "Ready-to-post social caption with a call to action",
      "hashtags": ["#shorts", "#reels", "#topic"]
    }
  ]
}

TRANSCRIPT:
${transcriptText}`;
}

function extractJsonObject(raw) {
  const str = String(raw || '').trim();
  const fenced = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : str;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('AI response did not contain valid JSON');
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

function normalizeAiClips(rawClips, source, totalDuration) {
  const normalized = [];
  for (let i = 0; i < (rawClips || []).length; i++) {
    const c = rawClips[i];
    let start = parseTimestampToSeconds(c.start);
    let end = parseTimestampToSeconds(c.end);
    if (start === null || end === null || end <= start + 3) continue;
    if (totalDuration > 0) {
      start = Math.min(start, Math.max(0, totalDuration - 5));
      end = Math.min(end, totalDuration);
      if (end <= start + 3) continue;
    }
    const clamp = (v, fallback = 75) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(1, Math.min(99, Math.round(n))) : fallback;
    };
    const score = clamp(c.score, 80);
    const b = c.breakdown || {};
    normalized.push({
      id: `clip-${Date.now().toString(36)}-${source}-${i + 1}`,
      title: String(c.title || 'Highlight Clip').slice(0, 90),
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      duration: Number((end - start).toFixed(2)),
      score,
      breakdown: {
        hook: clamp(b.hook, score),
        value: clamp(b.value, score - 4),
        emotion: clamp(b.emotion, score - 3),
        retention: clamp(b.retention, score),
        clarity: clamp(b.clarity, score + 1)
      },
      category: String(c.category || 'Highlight').slice(0, 24),
      hook: String(c.hook || '').slice(0, 220),
      reason: String(c.reason || 'Strong standalone moment picked by AI.').slice(0, 260),
      excerpt: String(c.excerpt || c.hook || '').slice(0, 320),
      caption: String(c.caption || c.title || '').slice(0, 600),
      hashtags: Array.isArray(c.hashtags) ? c.hashtags.slice(0, 8).map((h) => (String(h).startsWith('#') ? String(h) : `#${h}`)) : ['#shorts', '#clips'],
      status: 'new',
      source,
      startLabel: formatTime(start),
      endLabel: formatTime(end)
    });
  }
  return normalized;
}

function deduplicateClips(clips, maxClips) {
  const sorted = [...clips].sort((a, b) => b.score - a.score);
  const picked = [];
  for (const cand of sorted) {
    const overlaps = picked.some((p) => {
      const ov = Math.min(cand.end, p.end) - Math.max(cand.start, p.start);
      if (ov <= 0) return false;
      const minLen = Math.min(cand.duration, p.duration);
      return ov / Math.max(1, minLen) > 0.25 || ov > 8;
    });
    if (!overlaps) picked.push(cand);
    if (picked.length >= maxClips) break;
  }
  return picked;
}

async function callGeminiText({ apiKey, model, prompt }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.35,
        responseMimeType: 'application/json'
      }
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error?.message || `Gemini API returned HTTP ${resp.status}`);
  }
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  return extractJsonObject(text);
}

async function callOpenAiCompatible({ apiKey, baseUrl, model, prompt }) {
  const cleanBase = String(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = `${cleanBase}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    model,
    temperature: 0.35,
    messages: [
      { role: 'system', content: 'You find the best viral short-form clips from long videos. Respond strictly with valid JSON.' },
      { role: 'user', content: prompt }
    ]
  };
  // Use JSON mode for providers that support it (OpenAI, Groq)
  if (/openai\.com|groq\.com|together\.xyz|openrouter\.ai/i.test(cleanBase)) {
    body.response_format = { type: 'json_object' };
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error?.message || `LLM API returned HTTP ${resp.status}`);
  }
  const text = data?.choices?.[0]?.message?.content || '';
  return extractJsonObject(text);
}

async function handleAnalyzeTranscript(req, res) {
  const body = await readJsonBody(req);
  const segments = Array.isArray(body.segments) && body.segments.length
    ? parseTranscript(body.segments, { duration: body.duration })
    : parseTranscript(body.transcript || '', { duration: body.duration });

  if (!segments.length) {
    sendJson(res, 400, { error: 'Please provide a transcript (SRT, VTT, YouTube timestamps, or plain text).' });
    return;
  }

  const totalDuration = Number(body.duration) || getTranscriptDuration(segments);
  const minDuration = Math.max(10, Number(body.minDuration) || 25);
  const maxDuration = Math.max(minDuration + 5, Number(body.maxDuration) || 75);
  const maxClips = Math.max(1, Math.min(40, Number(body.maxClips) || 10));
  const style = body.style || 'viral';
  const topic = String(body.topic || '').trim();
  const customPrompt = String(body.customPrompt || '').trim();
  const provider = body.provider || 'local';

  // Always compute baseline energy curve via local scorer (fast, great for timeline heatmap)
  const localResult = findClipsHeuristic(segments, {
    duration: totalDuration,
    minDuration,
    maxDuration,
    maxClips,
    style,
    topic,
    audioEnergy: body.audioEnergy,
    sceneEnergy: body.sceneEnergy
  });

  if (provider === 'local') {
    sendJson(res, 200, {
      provider: 'local',
      clips: localResult.clips,
      energyCurve: localResult.energyCurve,
      duration: totalDuration,
      segmentCount: segments.length
    });
    return;
  }

  const chunks = chunkTranscript(segments, { chunkSeconds: 960, overlapSeconds: 90 });
  const perChunkClips = Math.max(3, Math.ceil((maxClips * 1.4) / chunks.length));
  const collected = [];

  if (provider === 'gemini') {
    const apiKey = body.apiKey || process.env.GEMINI_API_KEY;
    const model = body.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    if (!apiKey) {
      sendJson(res, 400, { error: 'Gemini API key missing. Add it in Settings or set GEMINI_API_KEY in .env.' });
      return;
    }
    for (const chunk of chunks) {
      const prompt = buildClipPrompt({
        transcriptText: transcriptToText(chunk.segments),
        chunkStart: chunk.start,
        chunkEnd: chunk.end,
        minDuration,
        maxDuration,
        maxClips: perChunkClips,
        style,
        topic,
        customPrompt
      });
      const parsed = await callGeminiText({ apiKey, model, prompt });
      collected.push(...normalizeAiClips(parsed.clips, 'gemini', totalDuration));
    }
  } else if (provider === 'openai') {
    const baseUrl = body.baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const isOllama = /localhost|127\.0\.0\.1/i.test(baseUrl);
    const apiKey = body.apiKey || (/groq\.com/i.test(baseUrl) ? process.env.GROQ_API_KEY : process.env.OPENAI_API_KEY) || '';
    const model = body.model || process.env.OPENAI_MODEL || 'gpt-4o-mini';
    if (!apiKey && !isOllama) {
      sendJson(res, 400, { error: 'API key missing. Add your OpenAI/Groq/OpenRouter key in Settings.' });
      return;
    }
    for (const chunk of chunks) {
      const prompt = buildClipPrompt({
        transcriptText: transcriptToText(chunk.segments),
        chunkStart: chunk.start,
        chunkEnd: chunk.end,
        minDuration,
        maxDuration,
        maxClips: perChunkClips,
        style,
        topic,
        customPrompt
      });
      const parsed = await callOpenAiCompatible({ apiKey, baseUrl, model, prompt });
      collected.push(...normalizeAiClips(parsed.clips, 'openai', totalDuration));
    }
  } else {
    sendJson(res, 400, { error: `Unknown provider: ${provider}` });
    return;
  }

  const finalClips = deduplicateClips(collected, maxClips);
  sendJson(res, 200, {
    provider,
    chunksAnalyzed: chunks.length,
    clips: finalClips.length ? finalClips : localResult.clips,
    fallbackUsed: finalClips.length === 0,
    energyCurve: localResult.energyCurve,
    duration: totalDuration,
    segmentCount: segments.length
  });
}

async function readRawBody(req, limitBytes = 250 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        req.destroy();
        reject(new Error('File too large for direct server upload (max 250 MB). For multi-GB videos, upload an extracted audio track or transcript.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleAnalyzeVideo(req, res, urlObj) {
  const apiKey = req.headers['x-api-key'] || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    sendJson(res, 400, { error: 'Gemini API key required for direct video/audio analysis.' });
    return;
  }
  const model = urlObj.searchParams.get('model') || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const mimeType = req.headers['content-type'] || 'video/mp4';
  const fileName = decodeURIComponent(req.headers['x-file-name'] || 'video.mp4');
  const minDuration = Math.max(10, Number(urlObj.searchParams.get('minDuration')) || 25);
  const maxDuration = Math.max(minDuration + 5, Number(urlObj.searchParams.get('maxDuration')) || 75);
  const maxClips = Math.max(1, Math.min(30, Number(urlObj.searchParams.get('maxClips')) || 8));
  const style = urlObj.searchParams.get('style') || 'viral';
  const topic = urlObj.searchParams.get('topic') || '';

  const buffer = await readRawBody(req);
  if (!buffer.length) {
    sendJson(res, 400, { error: 'Empty media upload.' });
    return;
  }

  // Step 1: Start Gemini Files API resumable upload
  const initResp = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(buffer.length),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ file: { display_name: fileName } })
    }
  );
  if (!initResp.ok) {
    const errText = await initResp.text();
    throw new Error(`Gemini upload init failed: ${errText.slice(0, 300)}`);
  }
  const uploadUrl = initResp.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('Gemini did not return an upload URL.');

  // Step 2: Upload bytes
  const putResp = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(buffer.length),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize'
    },
    body: buffer
  });
  const fileMeta = await putResp.json().catch(() => ({}));
  if (!putResp.ok || !fileMeta?.file?.name) {
    throw new Error(fileMeta?.error?.message || `Gemini file upload failed (HTTP ${putResp.status})`);
  }

  const remoteName = fileMeta.file.name;
  let activeFile = fileMeta.file;
  try {
    // Step 3: Poll until ACTIVE
    const deadline = Date.now() + 180_000;
    while (activeFile.state === 'PROCESSING' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000));
      const pollResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/${remoteName}?key=${encodeURIComponent(apiKey)}`);
      const pollData = await pollResp.json().catch(() => ({}));
      if (pollData?.state) activeFile = pollData;
      if (activeFile.state === 'FAILED') throw new Error('Gemini failed to process this media file.');
    }

    // Step 4: Multimodal clip detection + rough transcript generation
    const prompt = `Watch and listen carefully to this entire media file.
Find up to ${maxClips} of the best standalone short-form clips (${minDuration}-${maxDuration}s each).
Style focus: ${style}. ${topic ? `Priority topics: ${topic}.` : ''}
Also return brief timestamped transcript highlights covering the found clips.
Respond strictly with JSON:
{
  "clips": [
    {
      "title": "Punchy 5-9 word title",
      "start": 12.5,
      "end": 58.0,
      "score": 90,
      "breakdown": { "hook": 92, "value": 85, "emotion": 88, "retention": 91, "clarity": 89 },
      "category": "Viral Hook",
      "hook": "Opening spoken line",
      "reason": "Why it works visually and vocally",
      "caption": "Ready-to-post caption",
      "hashtags": ["#shorts", "#viral"]
    }
  ],
  "segments": [
    { "start": 12.5, "end": 18.0, "text": "Brief transcribed line..." }
  ]
}`;
    const genResp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { file_data: { mime_type: activeFile.mimeType || mimeType, file_uri: activeFile.uri } },
              { text: prompt }
            ]
          }],
          generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
        })
      }
    );
    const genData = await genResp.json().catch(() => ({}));
    if (!genResp.ok) {
      throw new Error(genData?.error?.message || `Gemini generation failed (HTTP ${genResp.status})`);
    }
    const text = genData?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    const parsed = extractJsonObject(text);
    const clips = deduplicateClips(normalizeAiClips(parsed.clips, 'gemini-video', 0), maxClips);
    const segments = Array.isArray(parsed.segments) ? parseTranscript(parsed.segments) : [];
    sendJson(res, 200, { provider: 'gemini-video', clips, segments });
  } finally {
    // Clean up remote Gemini file best-effort
    fetch(`https://generativelanguage.googleapis.com/v1beta/${remoteName}?key=${encodeURIComponent(apiKey)}`, {
      method: 'DELETE'
    }).catch(() => {});
  }
}

async function handleTranscribe(req, res, urlObj) {
  const provider = urlObj.searchParams.get('provider') || 'groq';
  const apiKey = req.headers['x-api-key'] || (provider === 'groq' ? process.env.GROQ_API_KEY : process.env.OPENAI_API_KEY);
  if (!apiKey) {
    sendJson(res, 400, { error: `API key required for ${provider} Whisper transcription.` });
    return;
  }
  const mimeType = req.headers['content-type'] || 'audio/mpeg';
  const fileName = decodeURIComponent(req.headers['x-file-name'] || 'audio.mp3');
  const buffer = await readRawBody(req, 30 * 1024 * 1024); // Whisper limit ~25MB

  const endpoint = provider === 'groq'
    ? 'https://api.groq.com/openai/v1/audio/transcriptions'
    : 'https://api.openai.com/v1/audio/transcriptions';
  const model = provider === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1';

  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType }), fileName);
  form.append('model', model);
  form.append('response_format', 'verbose_json');

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error?.message || `Whisper API returned HTTP ${resp.status}`);
  }

  const segments = Array.isArray(data.segments)
    ? parseTranscript(data.segments.map((s) => ({ start: s.start, end: s.end, text: s.text })))
    : parseTranscript(data.text || '', { duration: data.duration || 0 });

  sendJson(res, 200, {
    provider,
    model,
    duration: data.duration || getTranscriptDuration(segments),
    language: data.language || '',
    segments
  });
}

async function handleFfmpegExport(req, res) {
  const body = await readJsonBody(req);
  const inputPath = String(body.inputPath || '').trim();
  const start = Number(body.start);
  const end = Number(body.end);
  const vertical = Boolean(body.vertical);
  const title = slugify(body.title || 'clip');
  const ffmpegCmd = String(body.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg').trim();

  if (!inputPath || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    sendJson(res, 400, { error: 'Valid inputPath, start, and end timestamps are required.' });
    return;
  }
  if (!fs.existsSync(inputPath)) {
    sendJson(res, 404, { error: `Video file not found on disk: ${inputPath}` });
    return;
  }

  const probe = await probeBinary(ffmpegCmd, ['-version']);
  if (!probe.available) {
    sendJson(res, 400, { error: 'FFmpeg is not installed or not on PATH. Use the browser exporter or download the FFmpeg script instead.' });
    return;
  }

  const outName = `${title}_${Math.round(start)}-${Math.round(end)}${vertical ? '_9x16' : ''}.mp4`;
  const outPath = path.join(EXPORT_DIR, outName);

  const args = [
    '-y',
    '-ss', formatTime(start, { forceHours: true }),
    '-to', formatTime(end, { forceHours: true }),
    '-i', inputPath
  ];
  if (vertical) {
    args.push('-vf', 'crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=1080:1920', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-c:a', 'aac', '-b:a', '192k');
  } else {
    args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
  }
  args.push(outPath);

  await new Promise((resolve, reject) => {
    const proc = spawn(ffmpegCmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-400) || `FFmpeg exited with code ${code}`));
    });
  });

  sendJson(res, 200, {
    ok: true,
    outputPath: outPath,
    downloadUrl: `/api/exports/${encodeURIComponent(outName)}`
  });
}

async function handleProjects(req, res, pathname) {
  const idMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && !idMatch) {
    const files = (await fsp.readdir(DATA_DIR)).filter((f) => f.endsWith('.json'));
    const list = [];
    for (const f of files) {
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(DATA_DIR, f), 'utf8'));
        list.push({
          id: raw.id,
          name: raw.name,
          updatedAt: raw.updatedAt,
          duration: raw.duration || 0,
          clipCount: Array.isArray(raw.clips) ? raw.clips.length : 0,
          segmentCount: Array.isArray(raw.segments) ? raw.segments.length : 0
        });
      } catch {}
    }
    list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    sendJson(res, 200, { projects: list });
    return;
  }

  if (req.method === 'GET' && idMatch) {
    const file = path.join(DATA_DIR, `${idMatch[1]}.json`);
    if (!fs.existsSync(file)) {
      sendJson(res, 404, { error: 'Project not found' });
      return;
    }
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
    sendJson(res, 200, { project: raw });
    return;
  }

  if (req.method === 'POST' && !idMatch) {
    const body = await readJsonBody(req);
    const id = String(body.id || `proj-${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');
    const record = {
      ...body,
      id,
      name: String(body.name || 'Untitled Video Project').slice(0, 120),
      updatedAt: new Date().toISOString()
    };
    await fsp.writeFile(path.join(DATA_DIR, `${id}.json`), JSON.stringify(record, null, 2), 'utf8');
    sendJson(res, 200, { ok: true, id, updatedAt: record.updatedAt });
    return;
  }

  if (req.method === 'DELETE' && idMatch) {
    const file = path.join(DATA_DIR, `${idMatch[1]}.json`);
    if (fs.existsSync(file)) await fsp.unlink(file);
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}

function serveStaticFile(res, baseDir, relPath) {
  const safePath = path.normalize(path.join(baseDir, relPath));
  if (!safePath.startsWith(baseDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(safePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60'
    });
    fs.createReadStream(safePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      const caps = await getCapabilities(urlObj.searchParams.get('ffmpegPath') || undefined);
      sendJson(res, 200, caps);
      return;
    }
    if (pathname === '/api/analyze/transcript' && req.method === 'POST') {
      await handleAnalyzeTranscript(req, res);
      return;
    }
    if (pathname === '/api/analyze/video' && req.method === 'POST') {
      await handleAnalyzeVideo(req, res, urlObj);
      return;
    }
    if (pathname === '/api/transcribe' && req.method === 'POST') {
      await handleTranscribe(req, res, urlObj);
      return;
    }
    if (pathname === '/api/export/ffmpeg' && req.method === 'POST') {
      await handleFfmpegExport(req, res);
      return;
    }
    if (pathname.startsWith('/api/exports/') && req.method === 'GET') {
      const fileName = decodeURIComponent(pathname.replace('/api/exports/', ''));
      const fullPath = path.normalize(path.join(EXPORT_DIR, path.basename(fileName)));
      if (!fullPath.startsWith(EXPORT_DIR) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const stat = fs.statSync(fullPath);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${path.basename(fullPath)}"`
      });
      fs.createReadStream(fullPath).pipe(res);
      return;
    }
    if (pathname.startsWith('/api/projects')) {
      await handleProjects(req, res, pathname);
      return;
    }

    // Shared ES modules for DRY browser + Node logic
    if (pathname.startsWith('/lib/')) {
      serveStaticFile(res, LIB_DIR, pathname.slice('/lib/'.length));
      return;
    }

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    serveStaticFile(res, PUBLIC_DIR, rel);
  } catch (err) {
    console.error('[ClipForge API Error]', pathname, err?.message || err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err?.message || 'Internal server error' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  ClipForge AI is running at http://${HOST}:${PORT}\n`);
  getCapabilities().then((c) => {
    console.log(`  Node: ${c.nodeVersion}`);
    console.log(`  FFmpeg: ${c.ffmpeg.available ? 'READY (' + c.ffmpeg.version + ')' : 'Not detected (browser export + script export still work!)'}`);
    console.log(`  Gemini key in .env: ${c.envKeys.gemini ? 'Yes' : 'No (set in Settings or use Local Engine)'}`);
    console.log('');
  });
});
