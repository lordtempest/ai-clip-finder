import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkTranscript,
  formatTime,
  parseTimestampToSeconds,
  parseTranscript,
  snapToBoundary
} from '../lib/transcript.mjs';
import { findClipsHeuristic } from '../lib/clip-scorer.mjs';
import {
  exportBashScript,
  exportClipSrt,
  exportClipVtt,
  exportCsv,
  exportEdl,
  exportPowerShellScript
} from '../lib/exporters.mjs';
import { DEMO_PROJECT } from '../public/demo-data.js';

test('parseTimestampToSeconds handles HH:MM:SS, MM:SS, commas, brackets', () => {
  assert.equal(parseTimestampToSeconds('01:02:03'), 3723);
  assert.equal(parseTimestampToSeconds('[02:15]'), 135);
  assert.equal(parseTimestampToSeconds('00:01:12,500'), 72.5);
  assert.equal(parseTimestampToSeconds('45'), 45);
});

test('parseTranscript parses SRT, VTT, YouTube inline, and plain text', () => {
  const srt = `1\n00:00:01,000 --> 00:00:05,000\nHere is the truth nobody talks about!\n\n2\n00:00:05,000 --> 00:00:10,500\nRevenue jumped 300% overnight.\n`;
  const srtSegs = parseTranscript(srt);
  assert.equal(srtSegs.length, 2);
  assert.equal(srtSegs[0].start, 1);
  assert.equal(srtSegs[1].end, 10.5);

  const vtt = `WEBVTT\n\n00:00:00.000 --> 00:00:04.200\n<b>Hello</b> world\n`;
  const vttSegs = parseTranscript(vtt);
  assert.equal(vttSegs.length, 1);
  assert.equal(vttSegs[0].text, 'Hello world');

  const yt = `0:00 Host: Welcome back.\n0:14 Maya: Stop doing custom work for free users.\n0:40 Maya: That single rule changed everything.\n`;
  const ytSegs = parseTranscript(yt);
  assert.equal(ytSegs.length, 3);
  assert.equal(ytSegs[1].speaker, 'Maya');
  assert.equal(ytSegs[1].start, 14);
  assert.equal(ytSegs[1].end, 40);

  const plain = 'First sentence with context. Second sentence explains the strategy. Third sentence wraps up cleanly.';
  const plainSegs = parseTranscript(plain, { duration: 30 });
  assert.equal(plainSegs.length, 3);
  assert.ok(plainSegs[2].end > 25);
});

test('chunkTranscript splits long videos with overlap', () => {
  const chunks = chunkTranscript(DEMO_PROJECT.segments, { chunkSeconds: 1200, overlapSeconds: 120 });
  assert.ok(chunks.length >= 4, `expected >= 4 chunks for 92m demo, got ${chunks.length}`);
  assert.ok(chunks[1].start < chunks[0].end, 'chunks should overlap');
});

test('findClipsHeuristic finds ranked, non-overlapping clips on 92m demo', () => {
  const result = findClipsHeuristic(DEMO_PROJECT.segments, {
    duration: DEMO_PROJECT.duration,
    minDuration: 25,
    maxDuration: 80,
    maxClips: 8,
    style: 'viral'
  });

  assert.ok(result.clips.length >= 5, `expected >=5 clips, got ${result.clips.length}`);
  assert.equal(result.energyCurve.length, 120);

  // Verify sorted descending by score
  for (let i = 1; i < result.clips.length; i++) {
    assert.ok(result.clips[i - 1].score >= result.clips[i].score);
  }

  // Verify no heavy overlaps
  for (let i = 0; i < result.clips.length; i++) {
    for (let j = i + 1; j < result.clips.length; j++) {
      const a = result.clips[i];
      const b = result.clips[j];
      const ov = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      assert.ok(ov <= 8, `clips ${a.title} and ${b.title} overlapped by ${ov}s`);
    }
  }
});

test('findClipsHeuristic boosts topic keyword matches', () => {
  const result = findClipsHeuristic(DEMO_PROJECT.segments, {
    duration: DEMO_PROJECT.duration,
    minDuration: 20,
    maxDuration: 80,
    maxClips: 5,
    topic: 'negotiation, discount'
  });
  assert.ok(result.clips.length >= 1);
  const topJoined = `${result.clips[0].title} ${result.clips[0].excerpt}`.toLowerCase();
  assert.ok(topJoined.includes('negotiation') || topJoined.includes('discount'));
});

test('exporters produce valid SRT, VTT, EDL, CSV, PS1, and SH output', () => {
  const { clips } = findClipsHeuristic(DEMO_PROJECT.segments, {
    duration: DEMO_PROJECT.duration,
    minDuration: 25,
    maxDuration: 75,
    maxClips: 3
  });
  const first = clips[0];
  const srt = exportClipSrt(DEMO_PROJECT.segments, first.start, first.end);
  assert.ok(srt.includes('-->'));
  assert.ok(srt.startsWith('1\n00:00:'));

  const vtt = exportClipVtt(DEMO_PROJECT.segments, first.start, first.end);
  assert.ok(vtt.startsWith('WEBVTT'));

  const edl = exportEdl(clips, { title: 'Test Export' });
  assert.ok(edl.includes('TITLE: Test Export'));
  assert.ok(edl.includes('001  AX'));

  const csv = exportCsv(clips);
  assert.ok(csv.startsWith('"Rank","Title"'));

  const ps1 = exportPowerShellScript(clips, { inputFile: 'podcast.mp4', vertical: true });
  assert.ok(ps1.includes('crop=ih*9/16:ih'));
  assert.ok(ps1.includes('$InputVideo = "podcast.mp4"'));

  const sh = exportBashScript(clips, { inputFile: 'podcast.mp4', vertical: false });
  assert.ok(sh.includes('-c copy'));
});

test('snapToBoundary and formatTime work cleanly', () => {
  const snapped = snapToBoundary(DEMO_PROJECT.segments, 61, 'start', 6);
  assert.equal(snapped, 58);
  assert.equal(formatTime(3725), '01:02:05');
  assert.equal(formatTime(125), '02:05');
});
