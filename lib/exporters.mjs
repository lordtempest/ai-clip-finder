/**
 * Exporters for SRT, VTT, EDL (Premiere / DaVinci), CSV, JSON,
 * and batch FFmpeg cut scripts (.ps1 / .sh).
 */

import { formatEdlTime, formatSrtTime, formatTime, formatVttTime, sliceTranscript } from './transcript.mjs';

export function slugify(text, maxLen = 36) {
  return String(text || 'clip')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen) || 'clip';
}

export function exportClipSrt(segments, start, end) {
  const sliced = sliceTranscript(segments, start, end);
  return sliced
    .map((seg, i) => {
      const s = Math.max(0, seg.start - start);
      const e = Math.min(end - start, Math.max(s + 0.3, seg.end - start));
      return `${i + 1}\n${formatSrtTime(s)} --> ${formatSrtTime(e)}\n${seg.text}`;
    })
    .join('\n\n') + (sliced.length ? '\n' : '');
}

export function exportClipVtt(segments, start, end) {
  const sliced = sliceTranscript(segments, start, end);
  const body = sliced
    .map((seg) => {
      const s = Math.max(0, seg.start - start);
      const e = Math.min(end - start, Math.max(s + 0.3, seg.end - start));
      return `${formatVttTime(s)} --> ${formatVttTime(e)}\n${seg.text}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

export function exportEdl(clips, { title = 'ClipForge AI Export', fps = 30 } = {}) {
  const lines = [`TITLE: ${title}`, 'FCM: NON-DROP FRAME', ''];
  let recCursor = 0;
  clips.forEach((clip, idx) => {
    const num = String(idx + 1).padStart(3, '0');
    const dur = Math.max(1, clip.end - clip.start);
    const srcIn = formatEdlTime(clip.start, fps);
    const srcOut = formatEdlTime(clip.end, fps);
    const recIn = formatEdlTime(recCursor, fps);
    const recOut = formatEdlTime(recCursor + dur, fps);
    recCursor += dur;
    lines.push(`${num}  AX       V     C        ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${clip.title}`);
    lines.push(`* SCORE: ${clip.score}/99 | ${clip.category || 'Clip'}`);
    lines.push('');
  });
  return lines.join('\n');
}

function csvCell(v) {
  const s = String(v ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

export function exportCsv(clips) {
  const header = ['Rank', 'Title', 'Start', 'End', 'Duration (s)', 'Score', 'Category', 'Status', 'Hook', 'Why It Works', 'Hashtags'];
  const rows = clips.map((c, i) => [
    i + 1,
    c.title,
    formatTime(c.start, { forceHours: true }),
    formatTime(c.end, { forceHours: true }),
    Math.round(c.end - c.start),
    c.score,
    c.category || '',
    c.status || 'new',
    c.hook || '',
    c.reason || '',
    (c.hashtags || []).join(' ')
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
}

export function buildFfmpegCommand(clip, { inputFile = 'input.mp4', outputFile, vertical = false } = {}) {
  const out = outputFile || `clips/${String(1).padStart(2, '0')}_${slugify(clip.title)}.mp4`;
  const start = formatTime(clip.start, { forceHours: true });
  const end = formatTime(clip.end, { forceHours: true });
  if (vertical) {
    return `ffmpeg -y -ss ${start} -to ${end} -i "${inputFile}" -vf "crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=1080:1920" -c:v libx264 -preset fast -crf 20 -c:a aac -b:a 192k "${out}"`;
  }
  return `ffmpeg -y -ss ${start} -to ${end} -i "${inputFile}" -c copy -avoid_negative_ts make_zero "${out}"`;
}

export function exportPowerShellScript(clips, { inputFile = 'input.mp4', vertical = false } = {}) {
  const lines = [
    '# ClipForge AI - Batch FFmpeg Clip Exporter (Windows PowerShell)',
    '# Usage: Place in the same folder as your video (or edit $InputVideo) and run: .\\export-clips.ps1',
    `$InputVideo = "${inputFile.replace(/"/g, '`"')}"`,
    '$OutDir = "clips"',
    'New-Item -ItemType Directory -Force -Path $OutDir | Out-Null',
    ''
  ];
  clips.forEach((clip, i) => {
    const out = `$OutDir\\${String(i + 1).padStart(2, '0')}_${slugify(clip.title)}_${clip.score}.mp4`;
    lines.push(`# ${i + 1}. ${clip.title} (${formatTime(clip.start)} -> ${formatTime(clip.end)}, score ${clip.score})`);
    const cmd = buildFfmpegCommand(clip, { inputFile: '$InputVideo', outputFile: out, vertical });
    lines.push(cmd);
    lines.push('');
  });
  lines.push('Write-Host "Exported ' + clips.length + ' clips to $OutDir" -ForegroundColor Green');
  return lines.join('\r\n');
}

export function exportBashScript(clips, { inputFile = 'input.mp4', vertical = false } = {}) {
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `INPUT="${inputFile.replace(/"/g, '\\"')}"`,
    'OUT_DIR="clips"',
    'mkdir -p "$OUT_DIR"',
    ''
  ];
  clips.forEach((clip, i) => {
    const out = `$OUT_DIR/${String(i + 1).padStart(2, '0')}_${slugify(clip.title)}_${clip.score}.mp4`;
    lines.push(`# ${i + 1}. ${clip.title} (${formatTime(clip.start)} -> ${formatTime(clip.end)}, score ${clip.score})`);
    lines.push(buildFfmpegCommand(clip, { inputFile: '$INPUT', outputFile: out, vertical }));
    lines.push('');
  });
  lines.push(`echo "Exported ${clips.length} clips to $OUT_DIR"`);
  return lines.join('\n');
}
