# Krikbuzz Live

Real-time, mobile-first cricket match centre with WebSocket ball-by-ball streaming, over predictions, moderated fan chat, and grounded AI match analysis.

## Local Setup & Run

### 1. Backend (`/server`)
```bash
cd server
cp .env.example .env
npm install
npx prisma db push
npm start
```
Server runs on `http://localhost:5000` (WebSocket at `ws://localhost:5000/ws`).

### 2. Frontend (`/client`)
```bash
cd client
cp .env.example .env
npm install
npm run dev
```
Client runs on `http://localhost:5173`.

### 3. Contract Verification
With the server running:
```bash
node server/scripts/verify-contract.js
```

## Environment Variables (`.env.example`)
- `DATABASE_URL`: SQLite (`file:./dev.db`) for local dev, or PostgreSQL (`postgresql://...`) for Neon/Supabase in production.
- `JWT_SECRET`: Secret key for signing JWTs.
- `PORT`: HTTP/WS port (default `5000`).
- `LLM_PROVIDER`: `gemini` (Gemini 2.5 Flash) or `groq` (`llama-3.1-8b-instant`).
- `LLM_API_KEY`: Optional API key; deterministic fallback is used when unset.
- `REDIS_URL`: Optional Redis URL for multi-instance WebSocket pub/sub.
- `VITE_API_URL` / `VITE_WS_URL`: Frontend API and WebSocket base URLs.

## Seeded Test Credentials
- **Admin**: `admin@krikbuzz.com` / `Admin@123`
- **Fan**: `fan@krikbuzz.com` / `Fan@123`

## Feature Checklist
- [x] **M1**: Auth (Signup/Login), JWT Bearer middleware, RBAC (`admin` vs `fan`), idempotent seed
- [x] **M2**: Matches & sequenced ball feed (`GET /api/matches`, `GET /api/matches/:id/balls?since=`)
- [x] **M3**: Native WebSocket hub (`/ws`) with race-free reconnect replay & <100ms fanout
- [x] **M4**: Over predictions (`0-5`, `6-10`, `11+`), lock enforcement, automatic scoring & live leaderboard
- [x] **M5**: Fan chat with 5 msg/10s sliding-window rate limit (429) & keyword + AI moderation (422)
- [x] **M6**: Non-blocking AI ball commentary & zero-hallucination "Ask the Match"
- [x] **M7**: Mobile-first React + Tailwind + Lucide PWA
- [x] **G1**: Optional `REDIS_URL` pub/sub with automatic in-memory fallback
- [x] **G2**: Innings summary highlights (`GET /api/matches/:id/summary` & WS `summary` event)
- [x] **Bonus**: Voice Ask (`SpeechRecognition`), PWA `manifest.json` + Service Worker offline scorecard

## AI Usage Log
Built with AI-assisted full-stack scaffolding, contract verification, and grounded LLM prompt engineering.
