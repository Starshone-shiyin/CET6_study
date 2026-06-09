# CET6 Practice Web App

A personal CET-6 practice website for reading, listening, writing, and translation drills.

## GitHub Pages

This repository is deployed as a static site with GitHub Actions and GitHub Pages.

Live site:

```text
https://starshone-shiyin.github.io/CET6_study/
```

The public site supports the static practice UI and browser local storage. Local-only features such as server-side LLM grading, server-synced progress, and mapped MP3 files require running the Python server below.

## Local Usage

Use the local server so the browser can load JSON data and optional local APIs:

```powershell
cd D:\Projects\Study_with_Codex\CET6\practice_6_13_reading\web_app
.\start_server.ps1
```

Then open:

```text
http://localhost:8765
```

## Files

| File | Purpose |
|---|---|
| `index.html` | Page entry |
| `styles.css` | Page styles |
| `app.js` | Rendering, timer, scoring, local progress, and optional LLM calls |
| `data/reading_real_exams.json` | Reading Section A/B/C data |
| `data/listening_practice.json` | Listening practice data |
| `data/writing_translation_real_exams.json` | Writing and translation data |
| `serve_app.py` | Local web server, API, and external audio mapping |
| `start_server.ps1` | Local startup script |

## Current Features

- Reading, listening, writing, and translation modules
- Compact practice selector
- Practice-specific timer
- Objective scoring with answers and explanations
- Writing and translation prompts with reference answers
- Browser local progress storage
