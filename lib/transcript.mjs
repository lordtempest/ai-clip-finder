/**
 * Transcript parsing, formatting, slicing, and chunking utilities.
 * Supports SRT, VTT, YouTube timestamps, JSON segments, and plain text.
 */

export function parseTimestampToSeconds(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, raw);
  const str = String(raw || '').trim().replace(',', '.').replace(/[\[\]()]/g, '');
  if (!str) return null;
  if (/^\d+(\.\d+)?$/.test(str)) return Math.max(0, parseFloat(str));
  const parts = str.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (nums.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function formatTime(seconds, { includeMs = false, forceHours = false } = {}) {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const base = hrs > 0 || forceHours
    ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
    : `${pad(mins)}:${pad(secs)}`;
  return includeMs ? `${base},${pad(ms % 1000, 3)}` : base;
}

export function formatSrtTime(seconds) {
  return formatTime(seconds, { includeMs: true, forceHours: true });
}

export function formatVttTime(seconds) {
  return formatSrtTime(seconds).replace(',', '.');
}

export function formatEdlTime(seconds, fps = 30) {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const frames = Math.floor((s - Math.floor(s)) * fps) % fps;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`;
}

function cleanText(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]+\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSegments(segments) {
  const cleaned = segments
    .map((seg, idx) => {
      const start = Math.max(0, Number(seg.start) || 0);
      const end = Number.isFinite(Number(seg.end)) && Number(seg.end) > start
        ? Number(seg.end)
        : start + Math.max(2, (cleanText(seg.text).split(/\s+/).filter(Boolean).length / 2.5));
      const text = cleanText(seg.text);
      if (!text) return null;
      return {
        id: seg.id ?? `seg-${idx}`,
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text,
        ...(seg.speaker ? { speaker: String(seg.speaker).trim() } : {})
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  // Fill overlapping ends lightly without erasing data
  for (let i = 0; i < cleaned.length - 1; i++) {
    if (cleaned[i].end > cleaned[i + 1].start && cleaned[i + 1].start > cleaned[i].start) {
      cleaned[i].end = Number(cleaned[i + 1].start.toFixed(2));
    }
    cleaned[i].id = `seg-${i}`;
  }
  if (cleaned.length) cleaned[cleaned.length - 1].id = `seg-${cleaned.length - 1}`;
  return cleaned;
}

export function parseTranscript(input, options = {}) {
  const totalDurationHint = Number(options.duration) || 0;
  if (Array.isArray(input)) {
    return normalizeSegments(input);
  }
  const raw = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!raw) return [];

  // 1. JSON array or { segments: [...] }
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed.segments || parsed.items || parsed.captions;
      if (Array.isArray(list)) {
        return normalizeSegments(list.map((x) => ({
          start: parseTimestampToSeconds(x.start ?? x.startTime ?? x.from ?? 0) ?? 0,
          end: parseTimestampToSeconds(x.end ?? x.endTime ?? x.to ?? null),
          text: x.text ?? x.caption ?? x.content ?? '',
          speaker: x.speaker
        })));
      }
    } catch {
      // Fall through to text parsers
    }
  }

  // 2. SRT / VTT cue blocks containing "-->"
  if (raw.includes('-->')) {
    const blocks = raw.split(/\n{2,}/);
    const segments = [];
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;
      if (/^WEBVTT/i.test(lines[0]) || /^NOTE\b/i.test(lines[0]) || /^STYLE\b/i.test(lines[0])) continue;
      const arrowIdx = lines.findIndex((l) => l.includes('-->'));
      if (arrowIdx === -1) continue;
      const arrowLine = lines[arrowIdx];
      const match = arrowLine.match(/(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}|\d{1,2}:\d{2}(?::\d{2})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}|\d{1,2}:\d{2}(?::\d{2})?)/);
      if (!match) continue;
      const start = parseTimestampToSeconds(match[1]);
      const end = parseTimestampToSeconds(match[2]);
      const text = lines.slice(arrowIdx + 1).join(' ');
      if (start !== null && end !== null && text) {
        segments.push({ start, end, text });
      }
    }
    if (segments.length) return normalizeSegments(segments);
  }

  // 3. YouTube / Podcast timestamped transcript lines
  //    Supports both "0:12 text" AND alternating lines: "0:12\ntext"
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const inlineRe = /^\[?\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?\]?\s*[-–—|]?\s+(.+)$/;
  const soloTimeRe = /^\[?\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?\]?$/;

  const ytSegments = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const solo = line.match(soloTimeRe);
    if (solo) {
      const start = parseTimestampToSeconds(solo[1]);
      const textParts = [];
      let j = i + 1;
      while (j < lines.length && !soloTimeRe.test(lines[j]) && !inlineRe.test(lines[j])) {
        textParts.push(lines[j]);
        j++;
      }
      if (start !== null && textParts.length) {
        ytSegments.push({ start, text: textParts.join(' ') });
      }
      i = j - 1;
      continue;
    }
    const inline = line.match(inlineRe);
    if (inline) {
      const start = parseTimestampToSeconds(inline[1]);
      if (start !== null) {
        // Check optional "Speaker: text"
        const body = inline[2];
        const spk = body.match(/^([A-Z][A-Za-z0-9 .'-]{1,24}):\s+(.+)$/);
        ytSegments.push({
          start,
          text: spk ? spk[2] : body,
          ...(spk ? { speaker: spk[1] } : {})
        });
      }
    }
  }
  if (ytSegments.length >= 2) {
    for (let i = 0; i < ytSegments.length; i++) {
      const next = ytSegments[i + 1];
      if (next) {
        ytSegments[i].end = Math.max(ytSegments[i].start + 0.5, next.start);
      } else {
        const words = ytSegments[i].text.split(/\s+/).filter(Boolean).length;
        const est = ytSegments[i].start + Math.max(3, words / 2.5);
        ytSegments[i].end = totalDurationHint > ytSegments[i].start ? totalDurationHint : est;
      }
    }
    return normalizeSegments(ytSegments);
  }

  // 4. Plain text fallback: split into sentences and estimate timestamps
  const sentences = raw
    .replace(/\n+/g, ' ')
    .match(/[^.!?]+[.!?]+|[^.!?]+$/g)
    ?.map((s) => s.trim())
    .filter(Boolean) || [];

  const totalWords = sentences.reduce((acc, s) => acc + s.split(/\s+/).filter(Boolean).length, 0) || 1;
  const targetTotal = totalDurationHint > 10 ? totalDurationHint : totalWords / 2.5; // ~150 wpm
  let cursor = 0;
  const plainSegments = sentences.map((sentence) => {
    const words = Math.max(1, sentence.split(/\s+/).filter(Boolean).length);
    const dur = Math.max(1.5, (words / totalWords) * targetTotal);
    const seg = { start: cursor, end: cursor + dur, text: sentence };
    cursor += dur;
    return seg;
  });
  return normalizeSegments(plainSegments);
}

export function getTranscriptDuration(segments) {
  if (!segments?.length) return 0;
  return Math.max(...segments.map((s) => Number(s.end) || 0));
}

export function sliceTranscript(segments, start, end) {
  return (segments || []).filter((seg) => seg.end > start + 0.15 && seg.start < end - 0.15);
}

export function transcriptToText(segments, { withTimestamps = true } = {}) {
  return (segments || [])
    .map((s) => {
      const spk = s.speaker ? `${s.speaker}: ` : '';
      return withTimestamps ? `[${formatTime(s.start)}] ${spk}${s.text}` : `${spk}${s.text}`;
    })
    .join('\n');
}

/**
 * Splits a long transcript into overlapping time chunks for LLM context limits.
 */
export function chunkTranscript(segments, { chunkSeconds = 900, overlapSeconds = 90 } = {}) {
  if (!segments?.length) return [];
  const total = getTranscriptDuration(segments);
  if (total <= chunkSeconds * 1.15) {
    return [{ index: 0, start: segments[0].start, end: total, segments }];
  }
  const chunks = [];
  const step = Math.max(60, chunkSeconds - overlapSeconds);
  for (let start = 0; start < total; start += step) {
    const end = Math.min(total, start + chunkSeconds);
    const segs = sliceTranscript(segments, start, end);
    if (segs.length) {
      chunks.push({ index: chunks.length, start, end, segments: segs });
    }
    if (end >= total) break;
  }
  return chunks;
}

/**
 * Snap a requested timestamp to the nearest clean segment boundary within tolerance.
 */
export function snapToBoundary(segments, timeSec, mode = 'start', toleranceSec = 6) {
  if (!segments?.length) return Math.max(0, timeSec);
  let best = timeSec;
  let bestDist = toleranceSec + 0.001;
  for (const seg of segments) {
    const candidate = mode === 'start' ? seg.start : seg.end;
    const dist = Math.abs(candidate - timeSec);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return Number(Math.max(0, best).toFixed(2));
}
