# ClipForge AI — Long Video Clip Finder

A local-first studio web app for finding, trimming, previewing, and exporting viral highlight clips from long videos (podcasts, interviews, lectures, webinars, streams).

## Quick Start

Zero external npm packages are required — just **Node.js 20+**.

```bash
cd ai-clip-finder
npm start
```

Or on Windows, double-click `start.bat`. Open **http://127.0.0.1:4173**.

## Features

- **Instant Offline AI Scorer (No API Key)**: Ranks non-overlapping highlight clips across hours of transcript using 5 weighted axes (Hook, Value, Emotion, Retention, Clarity), sentence-boundary snapping, keyword/topic search, and a timeline virality heatmap.
- **Pluggable LLM & Multimodal AI**:
  - **Google Gemini API** (`gemini-2.5-flash` / `gemini-2.5-pro`): Chunked transcript analysis for multi-hour videos **plus** direct multimodal *Gemini Watch Video* upload via the Files API.
  - **OpenAI-Compatible APIs**: OpenAI, Groq, OpenRouter, or local Ollama (`http://localhost:11434/v1`).
  - **Whisper Transcription**: Turn uploaded audio/video (<25 MB) into timestamped segments using Groq or OpenAI Whisper.
- **Long-Video Friendly Studio UI**:
  - Streams local videos directly from disk via `URL.createObjectURL` with zero upload delay.
  - Interactive multi-track timeline with `Fit / 2x / 5x / 10x` zoom, heatmap waveform, and **draggable In/Out trim handles**.
  - Aspect-ratio preview toggle (`16:9` / `9:16` / `1:1`) with horizontal crop pan and live burned-in captions.
  - Keyboard shortcuts: `Space` play/pause, `J`/`L` skip ±5s, `I`/`O` set In/Out, `[`/`]` prev/next clip.
- **Flexible Exporting** (works with or without FFmpeg):
  - **In-Browser Clip Recorder (`.webm`)** with optional `9:16` vertical framing & burned-in captions.
  - **One-click Export Pack**: Batch FFmpeg scripts (`.ps1` / `.sh`), DaVinci/Premiere `.edl`, `.csv`, `.json`, and re-zeroed `.srt` captions.
  - **Auto FFmpeg Detection**: If `ffmpeg` is on your `PATH` (or configured in Settings), lossless `.mp4` cutting unlocks directly inside the Editor tab.
- **Built-in 92-Minute Podcast Demo**: Explore the entire workflow immediately before loading a video.

## Configuration (Optional)

Copy `.env.example` to `.env`, or enter keys right inside the **Settings** dialog (stored only in your browser's `localStorage`).

## Tests

```bash
npm test
```
