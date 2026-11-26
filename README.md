# DGI Workflow Automation (`whisper-app`)

Backend service for the **David Graeber Institute (DGI) Public Talks** workflow: automating speaker invitations, scheduling, content production handoffs, and an internal **ChatGPT-style assistant** that reads and writes institute data across Airtable, WordPress, Google Calendar, and YouTube.

This repository is intended to live at:  
[github.com/davidgraeber-institute/dgi-workflow-automation](https://github.com/davidgraeber-institute/dgi-workflow-automation)

---

## What we are trying to achieve

### 1. End-to-end Public Talks operations

Reduce manual work when inviting speakers, confirming recordings, and moving talks through production:

| Stage | Automation |
|--------|------------|
| Invitation & replies | Gmail push (Pub/Sub) → AI classifies replies (accept / decline / reschedule / materials / etc.) |
| Booking | Cal.com webhooks → update Airtable, create Google Calendar events, send confirmations |
| Production | Trello cards for production and human-approval steps |
| Website | WordPress draft event pages generated with OpenAI |
| Voice notes | `/api/transcribe` — OpenAI Whisper for audio (e.g. from companion `plaud-app`) |
| Cross-tool glue | **n8n** workflows trigger sends and other steps via HTTP webhooks into this app |

**Source of truth for people, series, invitations, and talks:** Airtable (`People`, `Series`, `Invitations`, `Public Talks`).

### 2. Internal conversational assistant (chat UI)

A browser chat at **`/chat/`** where team members ask in natural language, for example:

- “How many posts did [author] write on WordPress?”
- “Add [name], [email] as a speaker” — with **duplicate detection** by email and name
- “Show pending invitations” / “Talks by [speaker]”
- “What’s on the calendar in the next 30 days?”
- “Search YouTube for talks about …” (optional, needs YouTube API keys)

**Claude (Anthropic)** decides which tools to call; results are summarized in plain language. Conversation history is stored in **SQLite** per session.

### 3. Reliable background processing

- SQLite (`better-sqlite3`) for deduplication (processed emails), job logging, Gmail watch state, and chat sessions  
- Cron: renew Gmail push watch every 6 days  
- Docker deployment with persistent `./data` volume  

---

## Tech stack

| Layer | Technology |
|--------|------------|
| Runtime | **Node.js 20+** |
| HTTP API | **Express 4** |
| Local persistence | **SQLite** (`better-sqlite3`, WAL mode) |
| CRM / workflow data | **Airtable** REST API |
| AI — email classification & WP copy | **OpenAI** (`gpt-4o-mini` via `openai` SDK) |
| AI — transcription | **OpenAI Whisper** API |
| AI — chat assistant | **Anthropic Claude** (`@anthropic-ai/sdk`, tool-use loop) |
| Email & calendar | **Google APIs** (`googleapis`) — Gmail + Calendar OAuth2 refresh token |
| Publishing | **WordPress** REST API (application passwords) |
| Task boards | **Trello** API |
| Scheduling product | **Cal.com** webhooks (HMAC verification) |
| Workflow automation | **n8n Cloud** — visual workflows call this app (`N8N_WEBHOOK_BASE`, `POST /api/n8n/invite`, optional `N8N_API_KEY`) |
| Video search (chat) | **YouTube Data API v3** (optional) |
| Container | **Docker** + **docker-compose** |
| Frontend (chat only) | Static HTML/CSS/JS + **marked.js** (CDN) for markdown |

**Not in this repo:** `plaud-app` (separate service) calls `whisper-app` for transcription using `INTERNAL_API_SECRET`.

---

## Architecture (high level)

```mermaid
flowchart LR
  subgraph inputs [Inbound events]
    Gmail[Gmail Pub/Sub]
    Cal[Cal.com webhooks]
    N8N[n8n]
    User[Browser /chat]
  end

  subgraph whisper [whisper-app Node.js]
    API[Express API]
    Chat[Claude + tools]
    DGI[dgi modules]
    DB[(SQLite)]
  end

  subgraph external [External services]
    AT[Airtable]
    WP[WordPress]
    GCal[Google Calendar]
    YT[YouTube]
    TR[Trello]
    OAI[OpenAI]
    ANT[Anthropic]
  end

  Gmail --> API
  Cal --> API
  N8N --> API
  User --> API
  API --> DGI
  API --> Chat
  Chat --> ANT
  Chat --> AT
  Chat --> WP
  Chat --> GCal
  Chat --> YT
  DGI --> AT
  DGI --> WP
  DGI --> GCal
  DGI --> TR
  DGI --> OAI
  API --> DB
  Chat --> DB
```

---

## Project layout

```
whisper-app/
├── public/chat/          # Static chat UI (/chat/)
├── src/
│   ├── index.js          # Express app, webhooks, cron
│   ├── db.js             # SQLite schema & helpers
│   ├── whisper.js        # OpenAI Whisper transcription
│   ├── chat/             # Claude assistant
│   │   ├── claude.js     # Tool definitions + agent loop
│   │   ├── router.js     # POST /api/chat/message
│   │   └── tools/        # airtable, wordpress, calendar, youtube
│   └── dgi/              # Public Talks automation
│       ├── airtable.js
│       ├── gmail.js
│       ├── classifier.js
│       ├── calendar.js
│       ├── wordpress.js
│       ├── trello.js
│       └── templates.js
├── scripts/              # e.g. renew-gmail-watch.sh
├── Dockerfile
├── docker-compose.yml
├── .env.example          # Copy to .env — never commit .env
└── package.json
```

---

## Configuration

1. Copy `.env.example` → `.env` and fill in values (see comments in the example file).
2. **Never commit `.env`** — it is listed in `.gitignore`.
3. Required for core DGI flows: Airtable, Google OAuth, Gmail Pub/Sub, Trello, WordPress, Cal.com secrets as used in your environment.
4. Required for chat: `ANTHROPIC_API_KEY`.
5. Optional for chat: `YOUTUBE_API_KEY`, `YOUTUBE_CHANNEL_ID`.

---

## Run locally

```bash
npm install
npm start
# or: npm run dev   (node --watch)
```

| URL | Purpose |
|-----|---------|
| `http://localhost:8000/health` | Health check |
| `http://localhost:8000/chat/` | Internal assistant UI |
| `POST /api/chat/message` | Chat API `{ "message", "sessionId?" }` |

Set `SQLITE_PATH` to a writable path on Windows, e.g. `./data/dgi.db`.

---

## Run with Docker

```bash
docker compose build
docker compose up -d
```

Mount `./data` for SQLite and audio uploads. Pass env via `env_file: .env` (on the server only).

---

## Key HTTP endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Liveness |
| POST | `/api/transcribe` | Whisper (internal auth header) |
| POST | `/webhook/gmail` | Gmail Pub/Sub push |
| POST | `/webhook/calcom` | Cal.com booking events |
| POST | `/api/n8n/invite` | Trigger invitation send |
| POST | `/api/chat/message` | Claude assistant |
| GET/DELETE | `/api/chat/sessions/:id` | Chat history / clear session |

---

## Security notes

- Protect webhooks with `GMAIL_WEBHOOK_TOKEN`, Cal.com HMAC, and `INTERNAL_API_SECRET`.
- Chat is intended for **internal team** use; place behind VPN, basic auth, or reverse-proxy rules in production (e.g. Caddy on `whisp.davidgraeber.org`).
- Restrict Airtable personal access tokens to the minimum bases/tables needed.

---

## Deployment

Production deployment is typically scripted from the parent `automation` repo (`deploy.ps1`): upload sources (excluding `node_modules` and `data`), copy `.env` securely to the VPS, `docker compose build && up -d`.

---

## License & contribution

Institute-internal workflow automation. Coordinate with DGI tech leads before changing production integrations or Airtable schema.