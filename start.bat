@echo off
title ClipForge AI - Long Video Clip Finder
cd /d "%~dp0"
echo Starting ClipForge AI on http://localhost:4173 ...
start "" http://localhost:4173
node server.mjs
pause
