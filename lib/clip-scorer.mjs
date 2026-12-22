/**
 * Smart zero-API-key heuristic AI clip finder.
 * Finds high-retention, non-overlapping viral clips from long video transcripts,
 * optionally boosted by real audio-energy peaks and visual scene-change density.
 */

import { formatTime, getTranscriptDuration } from './transcript.mjs';

const HOOK_PATTERNS = [
  /\b(here'?s the (truth|thing|secret|catch|problem|mistake|trick|reality))\b/i,
  /\b(nobody (tells|talks about|wants to admit))\b/i,
  /\b(most people (don'?t|get this wrong|fail|think))\b/i,
  /\b(stop (doing|making|believing|chasing|ignoring))\b/i,
  /\b(the biggest mistake|number one mistake|#1 mistake)\b/i,
  /\b(if i had to start over|if you only remember one thing)\b/i,
  /\b(let me tell you (a story|why|what happened))\b/i,
  /\b(unpopular opinion|hot take|contrarian|controversial)\b/i,
  /\b(why (does|do|is|are|did) (everyone|nobody|most|so many))\b/i,
  /\b(wait until you hear|you won'?t believe|changed everything)\b/i,
  /\b(the moment i realized|that'?s when everything changed)\b/i,
  /\b(here are \d+|three (things|reasons|rules|steps|lessons)|five (things|reasons|mistakes))\b/i
];

const VALUE_PATTERNS = [
  /\b(framework|step one|step two|rule of thumb|formula|playbook|strategy|system|blueprint)\b/i,
  /\b(how to|exact way|literally just|do this instead|actionable|tactic|principle|lesson)\b/i,
  /\b(percent|%|\$\d[\d,.]*\s*(k|m|b|million|billion|thousand)?|\d+x|ten times|hundred times)\b/i,
  /\b(revenue|profit|growth|conversion|retention|customers|audience|compounding|leverage)\b/i,
  /\b(mistake|failure|burnout|focus|discipline|habit|negotiation|pricing|positioning)\b/i,
  /\b(because|therefore|which means|the reason is|as a result|specifically)\b/i
];

const EMOTION_PATTERNS = [
  /\b(insane|crazy|brutal|wild|shocking|terrifying|hilarious|heartbreaking|unbelievable|massive)\b/i,
  /\b(love|hate|obsessed|regret|afraid|scared|proud|angry|excited|laughed|cried|panicked)\b/i,
  /\b(never|always|literally|completely|destroyed|saved|changed my life|blew my mind)\b/i,
  /\[(laughter|laughs|applause|cheers|chuckles|music)\]/i,
  /!/
];

const PAYOFF_PATTERNS = [
  /\b(and that'?s why|that is the real|that'?s the secret|so the takeaway|bottom line)\b/i,
  /\b(that single decision|everything flipped|best decision|never looked back)\b/i,
  /\b(so next time|remember this|think about that|and it worked)\b/i
];

const WEAK_OPENER_RE = /^(and\s+then|and\s+so|yeah\s+so|uh+|um+|like\s+i\s+said|also,|anyway,|so\s+yeah|but\s+anyway|okay\s+next)\b/i;

const STYLE_WEIGHTS = {
  viral: { hook: 0.30, value: 0.18, emotion: 0.24, retention: 0.16, clarity: 0.12 },
  educational: { hook: 0.18, value: 0.38, emotion: 0.08, retention: 0.18, clarity: 0.18 },
  podcast: { hook: 0.24, value: 0.22, emotion: 0.22, retention: 0.18, clarity: 0.14 },
  storytelling: { hook: 0.22, value: 0.12, emotion: 0.30, retention: 0.20, clarity: 0.16 },
  debate: { hook: 0.28, value: 0.18, emotion: 0.30, retention: 0.12, clarity: 0.12 }
};

function countMatches(text, patterns) {
  let count = 0;
  for (const re of patterns) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    const m = text.match(g);
    if (m) count += Math.min(2, m.length);
  }
  return count;
}

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function avgInRange(curve, totalDuration, start, end) {
  if (!Array.isArray(curve) || !curve.length || totalDuration <= 0) return null;
  const i0 = Math.max(0, Math.floor((start / totalDuration) * curve.length));
  const i1 = Math.min(curve.length - 1, Math.ceil((end / totalDuration) * curve.length));
  let sum = 0;
  let peak = 0;
  let n = 0;
  for (let i = i0; i <= i1; i++) {
    const val = Number(curve[i]) || 0;
    sum += val;
    if (val > peak) peak = val;
    n++;
  }
  if (!n) return null;
  return { avg: sum / n, peak };
}

function deriveTitle(opener, fullText, keywordMatches) {
  const clean = opener
    .replace(/\[[^\]]+\]/g, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
  const sentences = clean.split(/(?<=[.!?])\s+/);
  let candidate = (sentences[0] || clean).replace(/^(so|well|and|but|look|listen),?\s+/i, '').trim();
  if (candidate.length < 18 && sentences[1]) {
    candidate = `${candidate} ${sentences[1]}`.trim();
  }
  if (candidate.length > 68) {
    candidate = candidate.slice(0, 65).replace(/\s+\S*$/, '') + '...';
  }
  if (candidate.length < 12 && keywordMatches.length) {
    candidate = `Key Takeaway on ${keywordMatches[0]}`;
  }
  if (!candidate) return 'Standout Moment';
  return candidate.charAt(0).toUpperCase() + candidate.slice(1);
}

function detectCategory(breakdown, fullText, keywordMatches) {
  if (keywordMatches.length) return 'Topic Match';
  if (/\b(unpopular opinion|hot take|disagree|wrong about|controversial)\b/i.test(fullText)) return 'Hot Take';
  if (/\b(story|happened|remember when|turned around|called me|walked into)\b/i.test(fullText)) return 'Story';
  if (/\b(framework|step one|rule of thumb|strategy|formula|how to)\b/i.test(fullText)) return 'Framework';
  if (/\b(laughter|laughs|hilarious|joke|funny)\b/i.test(fullText)) return 'Funny';
  if (breakdown.hook >= 80) return 'Viral Hook';
  if (breakdown.value >= 78) return 'Insight';
  if (breakdown.emotion >= 78) return 'High Energy';
  return 'Highlight';
}

function buildReason(breakdown, { hasAudioBoost, hasSceneBoost, keywordMatches, wpm }) {
  const parts = [];
  if (keywordMatches.length) parts.push(`hits "${keywordMatches.slice(0, 2).join(', ')}"`);
  if (breakdown.hook >= 75) parts.push('strong scroll-stopping opener');
  if (breakdown.value >= 75) parts.push('dense actionable insight');
  if (breakdown.emotion >= 75) parts.push('high emotional punch');
  if (hasAudioBoost) parts.push('vocal energy spike');
  if (hasSceneBoost) parts.push('dynamic visual cuts');
  if (wpm >= 135 && wpm <= 190) parts.push(`snappy pacing (${Math.round(wpm)} wpm)`);
  if (!parts.length) parts.push('coherent self-contained moment');
  const s = parts.slice(0, 3).join(' + ');
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}

function buildHashtags(category, keywords, title) {
  const tags = new Set(['#shorts', '#reels', '#clips']);
  const catTag = '#' + category.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (catTag.length > 2) tags.add(catTag);
  for (const kw of keywords.slice(0, 3)) {
    const t = '#' + kw.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (t.length > 2) tags.add(t);
  }
  const topicWords = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter((w) => w.length >= 6 && !['because', 'through', 'without', 'everyone', 'should', 'really', 'things', 'people', 'around', 'before'].includes(w));
  for (const w of topicWords.slice(0, 2)) tags.add('#' + w);
  return Array.from(tags).slice(0, 6);
}

export function findClipsHeuristic(segments, options = {}) {
  if (!Array.isArray(segments) || !segments.length) return { clips: [], energyCurve: [] };

  const totalDuration = Number(options.duration) || getTranscriptDuration(segments);
  const minDuration = Math.max(10, Number(options.minDuration) || 25);
  const maxDuration = Math.max(minDuration + 5, Number(options.maxDuration) || 75);
  const maxClips = Math.max(1, Math.min(40, Number(options.maxClips) || 10));
  const style = STYLE_WEIGHTS[options.style] ? options.style : 'viral';
  const weights = STYLE_WEIGHTS[style];
  const topicQuery = String(options.topic || '').trim();
  const keywords = topicQuery
    ? topicQuery.split(/[,;|]+|\s+and\s+/i).map((k) => k.trim()).filter((k) => k.length >= 2)
    : [];
  const audioEnergy = Array.isArray(options.audioEnergy) ? options.audioEnergy : null;
  const sceneEnergy = Array.isArray(options.sceneEnergy) ? options.sceneEnergy : null;

  const candidates = [];
  const n = segments.length;

  // Build candidate windows starting at each segment (striding if huge transcript)
  const stride = n > 1200 ? Math.ceil(n / 700) : 1;
  for (let i = 0; i < n; i += stride) {
    const startSeg = segments[i];
    const start = startSeg.start;
    if (totalDuration - start < Math.min(minDuration, totalDuration)) break;

    let fullText = '';
    let bestWindowForStart = null;
    for (let j = i; j < n; j++) {
      const seg = segments[j];
      const end = seg.end;
      const dur = end - start;
      fullText += (fullText ? ' ' : '') + seg.text;
      if (dur < minDuration) continue;
      if (dur > maxDuration + 8 && bestWindowForStart) break;

      const openerText = segments.slice(i, Math.min(n, i + 2)).map((s) => s.text).join(' ');
      const closerText = segments.slice(Math.max(i, j - 1), j + 1).map((s) => s.text).join(' ');
      const words = fullText.split(/\s+/).filter(Boolean).length;
      const wpm = words / Math.max(0.1, dur / 60);

      // 1. Hook score (opening matters most)
      const hookHits = countMatches(openerText, HOOK_PATTERNS);
      const hasQuestion = /\?/.test(openerText) ? 1 : 0;
      const hasNumber = /\b\d[\d,.]*%?\b/.test(openerText) ? 1 : 0;
      const openerPenalty = WEAK_OPENER_RE.test(startSeg.text.trim()) ? 16 : 0;
      let hook = 42 + hookHits * 20 + hasQuestion * 12 + hasNumber * 8 - openerPenalty;
      if (/^[A-Z0-9"“]/.test(startSeg.text.trim())) hook += 4;

      // 2. Value score
      const valHits = countMatches(fullText, VALUE_PATTERNS);
      const numDensity = Math.min(4, (fullText.match(/\b\d[\d,.]*%?|\$\d+/g) || []).length);
      let value = 36 + valHits * 11 + numDensity * 6;

      // 3. Emotion & energy score
      const emoHits = countMatches(fullText, EMOTION_PATTERNS);
      const exclamations = Math.min(4, (fullText.match(/!/g) || []).length);
      let emotion = 34 + emoHits * 13 + exclamations * 5;

      // Audio energy bonus (real signal when analyzed)
      const audioStats = avgInRange(audioEnergy, totalDuration, start, end);
      const hasAudioBoost = Boolean(audioStats && audioStats.avg >= 0.62);
      if (audioStats) {
        emotion += (audioStats.avg - 0.45) * 26 + Math.max(0, audioStats.peak - 0.72) * 18;
      }

      // 4. Retention & pacing score
      let retention = 50;
      if (wpm >= 130 && wpm <= 190) retention += 20;
      else if (wpm >= 105 && wpm <= 215) retention += 10;
      else retention -= 12;
      const payoffHits = countMatches(closerText, PAYOFF_PATTERNS);
      retention += payoffHits * 14;
      const endsCleanly = /[.!?]["'”)]?$/.test(seg.text.trim());
      if (endsCleanly) retention += 10;
      else retention -= 8;

      const sceneStats = avgInRange(sceneEnergy, totalDuration, start, end);
      const hasSceneBoost = Boolean(sceneStats && sceneStats.avg >= 0.58);
      if (sceneStats) {
        retention += (sceneStats.avg - 0.4) * 14;
      }

      // 5. Standalone clarity
      let clarity = 60;
      if (endsCleanly) clarity += 12;
      if (!WEAK_OPENER_RE.test(startSeg.text.trim())) clarity += 12;
      if (/^(he|she|they|it|that|this)\s+(was|is|said|did)\b/i.test(startSeg.text.trim())) clarity -= 14;
      const targetMid = (minDuration + maxDuration) / 2;
      const durDist = Math.abs(dur - targetMid) / Math.max(10, maxDuration - minDuration);
      clarity += Math.round((1 - Math.min(1, durDist)) * 12);

      // Keyword / Topic matching bonus
      const lower = fullText.toLowerCase();
      const keywordMatches = [];
      let kwBonus = 0;
      for (const kw of keywords) {
        const kwLower = kw.toLowerCase();
        if (lower.includes(kwLower)) {
          keywordMatches.push(kw);
          kwBonus += openerText.toLowerCase().includes(kwLower) ? 16 : 11;
        }
      }

      const breakdown = {
        hook: clamp(hook),
        value: clamp(value),
        emotion: clamp(emotion),
        retention: clamp(retention),
        clarity: clamp(clarity)
      };

      const rawScore =
        breakdown.hook * weights.hook +
        breakdown.value * weights.value +
        breakdown.emotion * weights.emotion +
        breakdown.retention * weights.retention +
        breakdown.clarity * weights.clarity +
        Math.min(28, kwBonus);

      const score = clamp(rawScore, 15, 99);

      if (!bestWindowForStart || score > bestWindowForStart.score || (score === bestWindowForStart.score && endsCleanly)) {
        bestWindowForStart = {
          start: Number(start.toFixed(2)),
          end: Number(end.toFixed(2)),
          duration: Number(dur.toFixed(2)),
          score,
          breakdown,
          hookText: openerText.slice(0, 140).trim(),
          excerpt: fullText.length > 320 ? fullText.slice(0, 317).trim() + '...' : fullText.trim(),
          keywordMatches,
          hasAudioBoost,
          hasSceneBoost,
          wpm,
          opener: startSeg.text
        };
      }
      if (dur >= maxDuration) break;
    }

    if (bestWindowForStart) candidates.push(bestWindowForStart);
  }

  // Build 120-bin virality curve for the timeline heatmap
  const bins = 120;
  const energyCurve = new Array(bins).fill(0.18);
  if (totalDuration > 0) {
    for (const c of candidates) {
      const mid = (c.start + c.end) / 2;
      const idx = Math.min(bins - 1, Math.max(0, Math.floor((mid / totalDuration) * bins)));
      energyCurve[idx] = Math.max(energyCurve[idx], c.score / 100);
    }
    // Mild smoothing
    const smoothed = energyCurve.map((v, i) => {
      const prev = energyCurve[Math.max(0, i - 1)];
      const next = energyCurve[Math.min(bins - 1, i + 1)];
      return Number(((prev * 0.25 + v * 0.5 + next * 0.25)).toFixed(3));
    });
    for (let i = 0; i < bins; i++) energyCurve[i] = smoothed[i];
  }

  // Sort by score descending, then apply Non-Maximum Suppression to avoid overlaps
  candidates.sort((a, b) => b.score - a.score);
  const selected = [];
  for (const cand of candidates) {
    const overlaps = selected.some((picked) => {
      const ov = Math.min(cand.end, picked.end) - Math.max(cand.start, picked.start);
      if (ov <= 0) return false;
      const minLen = Math.min(cand.duration, picked.duration);
      return ov / Math.max(1, minLen) > 0.22 || ov > 8;
    });
    if (overlaps) continue;
    selected.push(cand);
    if (selected.length >= maxClips) break;
  }

  // Format into rich Clip objects
  const clips = selected.map((c, idx) => {
    const title = deriveTitle(c.opener, c.excerpt, c.keywordMatches);
    const category = detectCategory(c.breakdown, c.excerpt, c.keywordMatches);
    const reason = buildReason(c.breakdown, c);
    const hashtags = buildHashtags(category, c.keywordMatches, title);
    return {
      id: `clip-${Date.now().toString(36)}-${idx + 1}`,
      title,
      start: c.start,
      end: c.end,
      duration: Number((c.end - c.start).toFixed(2)),
      score: c.score,
      breakdown: c.breakdown,
      category,
      hook: c.hookText,
      reason,
      excerpt: c.excerpt,
      caption: `${title}\n\n${c.hookText.length > 100 ? c.hookText : c.reason}\n\nWatch the full video for the breakdown. ${hashtags.join(' ')}`,
      hashtags,
      status: 'new', // new | starred | approved | discarded
      source: 'local',
      startLabel: formatTime(c.start),
      endLabel: formatTime(c.end)
    };
  });

  return { clips, energyCurve };
}
