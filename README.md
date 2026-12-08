# QuizPulse

A real-time, **200-player Kahoot-style live quiz web application** built with Node.js, Express, Socket.IO, and Vanilla HTML/CSS/JavaScript.

## Features

- **200-Player Real-Time Scalability**: Built for auditoriums, classrooms, and company all-hands with throttled/coalesced lobby and answer-progress broadcasts, compact per-player payloads, disabled WebSocket compression (`perMessageDeflate: false`), and automatic session reconnection.
- **Instant QR Code Join**: Automatically generates a crisp scannable SVG QR code pointing directly to your deployment URL (`/?pin=XXXXXX`), complete with an auditorium **Fullscreen Big QR Modal**, copyable join link, and 6-digit Game PIN.
- **Built-in Music & Sound Effects**: Self-contained Web Audio API synthesizer with zero external audio files — includes 3 selectable music themes (*Studio Funk*, *Arcade Pulse*, *Warm Lounge*), dynamic urgency tempo ramp during the last 5 seconds, countdown ticks, join pops, reveal chimes, and podium victory fanfare.
- **Curated Topic Picker & Multi-Topic Mix**: 8 built-in topics (80 verified questions across General Knowledge, Science & Space, World Geography, Tech & Coding, Pop Culture & Movies, History & Civilizations, Sports & Olympics, and Food & World Cuisine) with instant launch or custom multi-topic shuffling.
- **Full Manual Question Editor**: Create custom quizzes from scratch or load any topic pack into the editor. Supports 4-Choice and True/False questions, single or multiple correct answers, per-question timer (`5s`–`60s`), points multipliers (`1x`, `2x Double Points`, `0x No Points`), question reordering/duplication, browser `localStorage` persistence, and **JSON Import/Export**.
- **Complete Live Game Flow**: Animated Question Intro, live countdown HUD, real-time answer distribution bar chart, speed + streak scoring, Top 10 leaderboard, celebratory confetti podium, and one-click **CSV Results Export**.
- **One-Click Render Deployment**: Includes a ready-to-deploy `render.yaml` Blueprint with `/api/health` checks.

## Quick Start

```bash
npm install
npm start
```

Open `http://localhost:3000` in your browser.

## Run Automated 200-Player Load Test

```bash
npm test
```

Connects 200 real concurrent Socket.IO players into a room, validates the 201st player cap rejection, and runs a full multi-question game through to the final podium.

## Deploy to Render

1. Connect this repository (`badruzz26/quizpulse`) on [Render](https://render.com) using **New → Blueprint**.
2. Render automatically reads `render.yaml`, installs dependencies, runs `npm start`, and monitors `/api/health`.
3. Optional environment variables in `render.yaml`:
   - `MAX_PLAYERS` (default: `200`)
   - `MAX_ROOMS` (default: `25`)
