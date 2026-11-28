# DGI Public Talks — End-to-end workflow

This document describes how **whisper-app** runs from a new speaker invitation through recording confirmation and production handoff.

**Scheduling model:** staff coordinate date/time with the speaker **by email** (no self-booking). When a slot is agreed, staff (or n8n) call **`POST /api/invitations/confirm-recording`** to run calendar, email, and production automation.

**Actors:**

| Actor | Role |
|--------|------|
| **Staff** | Airtable, email threads, Google Calendar, Trello, WordPress review |
| **Speaker** | Receives email, replies |
| **Airtable** | Source of truth for people, series, invitations, talks |
| **whisper-app (Node.js)** | Gmail, AI classification, APIs, calendar, integrations |
| **n8n Cloud** | Optional triggers (send invite, confirm slot) |
| **SQLite** | Technical deduplication and chat history only |

---

## Phase 0 — Setup (one-time / ongoing)

1. **Airtable base** has tables: `People`, `Series`, `Invitations`, `Public Talks`.
2. **Staff** creates or selects a **Person** (speaker) and a **Series**, then creates an **Invitation** linked to both (status typically starts as Pending / ready to send).
3. **Google**: OAuth credentials + refresh token for Gmail send and Calendar API.
4. **Gmail push**: Pub/Sub topic → `POST /webhook/gmail` on whisper-app (with `GMAIL_WEBHOOK_TOKEN`).
5. **Cron** on the server renews the Gmail watch every **6 days**.
6. Optional: **n8n** workflow watches Airtable (e.g. status = “Ready to send”) and calls the Node APIs below.

---

## Phase 1 — Send invitation

### Step 1 — Trigger send

Staff either:

- Call **n8n**, which runs `POST /api/n8n/invite` with `{ "invitationId": "rec..." }`, or  
- Call that endpoint directly (header `x-internal-secret: INTERNAL_API_SECRET`).

### Step 2 — Node loads Airtable data

- Loads **Invitation**, linked **Person**, linked **Series**.
- Builds the invitation email from approved template (no booking link).

### Step 3 — Email goes out

- Sent from **GMAIL_SENDER** via Gmail API.
- **Airtable** invitation → status **`Sent`**, **Invitation Date** set.

### Step 4 — What the speaker sees

- Personalised invitation to join the series.
- Instructed to **reply by email** to suggest times or ask questions; team will coordinate scheduling.

---

## Phase 2 — Speaker replies (inbound email)

### Step 5 — Gmail notification

- New mail in inbox → Google **Pub/Sub** → `POST /webhook/gmail`.
- Node fetches new messages since last `historyId` (stored in SQLite `gmail_watch`).

### Step 6 — Match reply to invitation

- Ignore mail sent **from** `GMAIL_SENDER` (our own messages).
- Look up **open invitation** for sender email → Airtable **Person.Email**.
- If no match: log and **stop** (no automation).

### Step 7 — Deduplication

- If this Gmail `message_id` is already in SQLite **`processed_emails`**, **stop** (no double handling).

### Step 8 — AI classification (OpenAI)

- Classifies reply into one of: **accept**, **decline**, **reschedule**, **question**, **materials_sent**, **out_of_office**, **unknown**.
- Returns confidence, one-line summary, and whether to **escalate** to a human.

### Step 9 — Route by classification

| Label | Automated actions |
|--------|-------------------|
| **unknown**, **question**, or **escalate=true** | Trello **escalation** card; Airtable → **`Needs Human Review`**; staff reply by email |
| **accept** | Airtable → **`Accepted`**; Trello card: *“Speaker accepted — schedule recording”* (staff coordinate time by email) |
| **decline** | Auto **decline acknowledgement** email; Airtable → **`Declined`** |
| **reschedule** | Trello escalation; Airtable → **`Rescheduling`** |
| **out_of_office** | Log only |
| **materials_sent** | Trello card for staff to verify bio/photo/links in Airtable |

### Step 10 — Record processed

- Store `message_id` in **`processed_emails`** with action label.

> **Human step:** Between **accept** and **confirm-recording**, staff exchange emails with the speaker until date/time is agreed. This is intentional; the system does not auto-pick a slot.

---

## Phase 3 — Confirm recording (slot agreed)

### Step 11 — Staff agree slot with speaker

- Done outside the app (normal email). Optional: staff may create a draft event in Google Calendar manually.

### Step 12 — Trigger confirmation API

Staff or **n8n** calls:

```http
POST /api/invitations/confirm-recording
Header: x-internal-secret: <INTERNAL_API_SECRET>

{
  "invitationId": "recXXXXXXXX",
  "startTime": "2026-12-10T14:00:00.000Z",
  "endTime": "2026-12-10T15:30:00.000Z"
}
```

(`endTime` optional; default is start + 90 minutes. `notifySpeaker: false` skips confirmation email.)

### Step 13 — Airtable update

- Invitation → **`Confirmed`**
- **`Recording Date`** = `startTime`

### Step 14 — Google Calendar

- Creates **recording event** (title: Series — Speaker).
- Attendees: speaker email + institute sender.
- Description includes Airtable link (and series URL if set).
- Reminders: 7 days email + 1 hour popup (calendar defaults).
- **`Calendar Event ID`** saved on invitation.

### Step 15 — Confirmation email

- Speaker receives **confirmed date/time** and calendar link (unless `notifySpeaker: false`).

### Step 16 — Production handoff

- **Trello**: production card.
- **WordPress**: draft event page (OpenAI-generated copy).
- **Trello**: approval card for website/newsletter review (via wordpress module).

### Step 17 — Reminders (scheduled in Node)

- If recording is far enough in the future: **7-day** and **1-day** reminder emails to speaker (timeouts in running process).

---

## Phase 4 — Changes after confirmation

### Cancel

`POST /api/invitations/cancel-recording` with `{ "invitationId" }`:

- Airtable → **`Cancelled`**
- Deletes Google Calendar event if `Calendar Event ID` exists
- Trello escalation for staff

### Reschedule

`POST /api/invitations/reschedule-recording` with `{ "invitationId", "startTime", "endTime?" }`:

- Updates **Recording Date** in Airtable
- Patches existing Google Calendar event times

Staff may still handle nuanced reschedule **conversations** by email; use APIs when the new time is final.

---

## Phase 5 — Post-recording (mostly manual / future automation)

Typical institute steps **not fully automated** in this repo:

- Record talk, upload to YouTube
- Update **Public Talks** in Airtable, publish WordPress, newsletter

Chat assistant (`/chat/`) can help query/update Airtable and WordPress; production publishing remains staff-driven.

---

## Parallel: Internal chat assistant (`/chat/`)

Separate from the invitation pipeline:

1. Staff open **`/chat/`**.
2. Questions go to **Claude** with tools (Airtable search/insert with duplicate checks, WordPress post counts, calendar list, optional YouTube).
3. Session history stored in SQLite **`chat_sessions`**.

Does not replace the invitation API flow above.

---

## Parallel: Audio transcription

1. Companion **plaud-app** (or other internal client) posts audio to **`POST /api/transcribe`** with `x-internal-secret`.
2. **OpenAI Whisper** returns text.
3. Used for voice notes / Nika workflows — not required for Public Talks invitations.

---

## Data flow summary

```mermaid
flowchart TD
  A[Staff: Invitation in Airtable] --> B{n8n or API}
  B --> C[POST /api/n8n/invite]
  C --> D[Gmail: invitation email]
  D --> E[Speaker replies]
  E --> F[Pub/Sub → /webhook/gmail]
  F --> G[OpenAI classify]
  G --> H{Label}
  H -->|accept| I[Trello: schedule + Airtable Accepted]
  H -->|decline| J[Ack email + Declined]
  H -->|other| K[Trello / status update]
  I --> L[Staff email: agree time]
  L --> M[POST /api/invitations/confirm-recording]
  M --> N[Airtable Confirmed]
  M --> O[Google Calendar]
  M --> P[Confirm email]
  M --> Q[Trello + WP draft]
  M --> R[Reminders 7d / 1d]
```

---

## Airtable status cheat sheet

Align single-select options with code (exact spelling):

| Status | When |
|--------|------|
| Pending | Created, not sent |
| Sent | Invitation email sent |
| Accepted | Speaker accepted; awaiting agreed time |
| Confirmed | Slot confirmed via API |
| Declined | Speaker declined |
| Rescheduling | Speaker asked to reschedule |
| Needs Human Review | AI unsure or question |
| Cancelled | Recording cancelled |

---

## APIs quick reference

All internal APIs require header: **`x-internal-secret: INTERNAL_API_SECRET`**

| Endpoint | Purpose |
|----------|---------|
| `POST /api/n8n/invite` | Send invitation email |
| `POST /api/invitations/confirm-recording` | Lock slot + GCal + production |
| `POST /api/invitations/cancel-recording` | Cancel |
| `POST /api/invitations/reschedule-recording` | New times |
| `POST /webhook/gmail` | Gmail Pub/Sub (Google) |
| `GET /health` | Liveness |

---

## What is *not* in this workflow

- **Cal.com** / speaker self-booking (removed)
- **MySQL** in whisper-app (WordPress host DB is separate)
- Automatic sync of all WordPress posts into Airtable

**Single source of truth for invitations and speakers:** **Airtable**.