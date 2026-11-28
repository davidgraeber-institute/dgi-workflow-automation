'use strict';
require('dotenv').config();
const express  = require('express');
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');
const cron     = require('node-cron');
const chatRouter = require('./chat/router');

const { initDb }        = require('./db');
const { transcribeFile }= require('./whisper');
const classifier        = require('./dgi/classifier');
const gmail             = require('./dgi/gmail');
const booking           = require('./dgi/booking');

const app  = express();
const PORT = process.env.PORT || 8000;
const HOST = process.env.HOST || '0.0.0.0';

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false }));

// ── Static files (chat UI) ────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, '..', 'public')));

// ── Chat API ──────────────────────────────────────────────────────────────────
app.use('/api/chat', chatRouter);

// Audio upload — stored in /app/data/audio, cleaned up after processing
const upload = multer({
  dest: path.join(process.env.SQLITE_PATH ? path.dirname(process.env.SQLITE_PATH) : '/app/data', 'audio'),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB max
});

// ── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

// ── Whisper transcription ─────────────────────────────────────────────────────
// Called internally by plaud-app to transcribe audio files
app.post('/api/transcribe', verifyInternal, upload.single('audio'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No audio file provided' });
  try {
    const transcript = await transcribeFile(req.file.path, req.body.language || 'en');
    deleteFile(req.file.path);
    res.json({ transcript });
  } catch (err) {
    deleteFile(req.file?.path);
    console.error('[transcribe]', err.message);
    res.status(500).json({ error: 'Transcription failed', detail: err.message });
  }
});

// ── Gmail Pub/Sub push webhook ────────────────────────────────────────────────
// Google Cloud Pub/Sub sends a POST here when a new email arrives
app.post('/webhook/gmail', async (req, res) => {
  // Acknowledge immediately so Pub/Sub doesn't retry
  res.sendStatus(204);

  try {
    const message = req.body?.message;
    if (!message) return;

    // Verify this came from our Pub/Sub topic
    const token = req.query.token || req.headers['x-webhook-token'];
    if (token !== process.env.GMAIL_WEBHOOK_TOKEN) {
      console.warn('[gmail-webhook] Invalid token');
      return;
    }

    // Decode the Pub/Sub message (base64-encoded Gmail notification)
    const data = JSON.parse(Buffer.from(message.data, 'base64').toString());
    console.log('[gmail-webhook] notification:', JSON.stringify(data));

    // Fetch new unread messages since last historyId
    await gmail.processNewMessages(data.historyId);
  } catch (err) {
    console.error('[gmail-webhook]', err.message);
  }
});

// ── n8n trigger endpoint (called by n8n Cloud workflows) ─────────────────────
app.post('/api/n8n/invite', verifyInternal, async (req, res) => {
  const { invitationId } = req.body;
  if (!invitationId) return res.status(400).json({ error: 'invitationId required' });
  try {
    const result = await gmail.sendInvitation(invitationId);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Manual scheduling (team confirms slot after email coordination) ─────────────
app.post('/api/invitations/confirm-recording', verifyInternal, async (req, res) => {
  const { invitationId, startTime, endTime, notifySpeaker } = req.body;
  if (!invitationId || !startTime) {
    return res.status(400).json({ error: 'invitationId and startTime are required (ISO 8601)' });
  }
  try {
    const result = await booking.confirmRecordingSlot({
      invitationId, startTime, endTime, notifySpeaker: notifySpeaker !== false,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[confirm-recording]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/invitations/cancel-recording', verifyInternal, async (req, res) => {
  const { invitationId } = req.body;
  if (!invitationId) return res.status(400).json({ error: 'invitationId required' });
  try {
    const result = await booking.cancelRecordingSlot({ invitationId });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/invitations/reschedule-recording', verifyInternal, async (req, res) => {
  const { invitationId, startTime, endTime } = req.body;
  if (!invitationId || !startTime) {
    return res.status(400).json({ error: 'invitationId and startTime are required' });
  }
  try {
    const result = await booking.rescheduleRecordingSlot({ invitationId, startTime, endTime });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Cron: renew Gmail push watch every 6 days ─────────────────────────────────
cron.schedule('0 8 */6 * *', async () => {
  console.log('[cron] Renewing Gmail push watch');
  try {
    await gmail.renewWatch();
    console.log('[cron] Gmail watch renewed');
  } catch (err) {
    console.error('[cron] Gmail watch renewal failed:', err.message);
  }
});

// ── Helpers ───────────────────────────────────────────────────────────────────
function verifyInternal(req, res, next) {
  const secret = req.headers['x-internal-secret'];
  if (secret !== process.env.INTERNAL_API_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

function deleteFile(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, (err) => {
    if (err && err.code !== 'ENOENT') console.warn('[cleanup]', err.message);
  });
}

// ── Start ─────────────────────────────────────────────────────────────────────
async function start() {
  await initDb();
  await gmail.registerWatch().catch(err =>
    console.warn('[startup] Gmail watch registration failed (will retry on cron):', err.message)
  );
  app.listen(PORT, HOST, () => {
    console.log(`[whisper-app] listening on ${HOST}:${PORT}`);
  });
}

start().catch(err => {
  console.error('[startup] Fatal error:', err);
  process.exit(1);
});
