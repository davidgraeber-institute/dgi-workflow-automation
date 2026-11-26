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
const airtable          = require('./dgi/airtable');
const calendar          = require('./dgi/calendar');
const trello            = require('./dgi/trello');
const wordpress         = require('./dgi/wordpress');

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

// ── Cal.com booking webhook ───────────────────────────────────────────────────
app.post('/webhook/calcom', async (req, res) => {
  // Verify Cal.com webhook signature
  const sig = req.headers['x-cal-signature-256'];
  if (!calendar.verifyCalcomSignature(sig, JSON.stringify(req.body))) {
    return res.status(401).json({ error: 'Invalid signature' });
  }
  res.sendStatus(200);

  const { triggerEvent, payload } = req.body;
  console.log('[calcom-webhook] event:', triggerEvent);

  try {
    if (triggerEvent === 'BOOKING_CREATED') {
      await handleBookingCreated(payload);
    } else if (triggerEvent === 'BOOKING_CANCELLED') {
      await handleBookingCancelled(payload);
    } else if (triggerEvent === 'BOOKING_RESCHEDULED') {
      await handleBookingRescheduled(payload);
    }
  } catch (err) {
    console.error('[calcom-webhook]', err.message);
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

// ── Booking handlers ──────────────────────────────────────────────────────────
async function handleBookingCreated(payload) {
  const { uid, startTime, endTime, attendees, title } = payload;
  console.log('[booking-created]', uid, title);

  // Find the matching invitation in Airtable by attendee email
  const attendeeEmail = attendees?.find(a => !a.organizer)?.email;
  if (!attendeeEmail) return;

  const invitation = await airtable.findInvitationByEmail(attendeeEmail);
  if (!invitation) {
    console.warn('[booking-created] No invitation found for', attendeeEmail);
    return;
  }

  // Update Airtable invitation → Confirmed
  await airtable.updateInvitationStatus(invitation.id, 'Confirmed', {
    'Recording Date': startTime,
    'Cal.com Booking UID': uid,
  });

  // Get full people + series info
  const person  = await airtable.getPersonById(invitation.fields['Person'][0]);
  const series  = await airtable.getSeriesById(invitation.fields['Series'][0]);

  // Create Google Calendar event
  const calEvent = await calendar.createRecordingEvent({
    title:    `${series.fields.Name} — ${person.fields.Name}`,
    start:    startTime,
    end:      endTime,
    attendees,
    airtableLink: `https://airtable.com/${process.env.DGI_AIRTABLE_BASE_ID}/${invitation.id}`,
    seriesUrl:    series.fields['Website URL'] || '',
  });

  // Update Airtable with calendar event link
  await airtable.updateInvitationStatus(invitation.id, 'Confirmed', {
    'Calendar Event ID': calEvent.id,
  });

  // Send confirmation email to speaker
  await gmail.sendConfirmation(invitation, person, series, startTime, calEvent);

  // Create Trello production card
  await trello.createProductionCard({ invitation, person, series, startTime, calEvent });

  // Create WordPress draft event page
  await wordpress.createEventDraft({ invitation, person, series, startTime });

  // Schedule reminders (7 days + 1 day before)
  scheduleReminders(invitation, person, series, startTime);

  console.log('[booking-created] fully processed for', attendeeEmail);
}

async function handleBookingCancelled(payload) {
  const { uid } = payload;
  const invitation = await airtable.findInvitationByCalcomUid(uid);
  if (!invitation) return;

  await airtable.updateInvitationStatus(invitation.id, 'Cancelled');
  if (invitation.fields['Calendar Event ID']) {
    await calendar.deleteEvent(invitation.fields['Calendar Event ID']);
  }
  await trello.createEscalationCard({
    title: `Cancellation: ${invitation.fields['Speaker Name'] || 'Speaker'}`,
    description: `Cal.com booking ${uid} was cancelled. Please decide whether to reschedule.`,
    invitationId: invitation.id,
  });
}

async function handleBookingRescheduled(payload) {
  const { uid, startTime, endTime } = payload;
  const invitation = await airtable.findInvitationByCalcomUid(uid);
  if (!invitation) return;

  await airtable.updateInvitationStatus(invitation.id, 'Confirmed', { 'Recording Date': startTime });
  if (invitation.fields['Calendar Event ID']) {
    await calendar.updateEvent(invitation.fields['Calendar Event ID'], { start: startTime, end: endTime });
  }
}

// ── Scheduled reminders ───────────────────────────────────────────────────────
function scheduleReminders(invitation, person, series, startTime) {
  const start  = new Date(startTime);
  const minus7 = new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000);
  const minus1 = new Date(start.getTime() - 1 * 24 * 60 * 60 * 1000);
  const now    = Date.now();

  if (minus7.getTime() > now) {
    setTimeout(() => gmail.sendReminder(invitation, person, series, startTime, '7 days'),
      minus7.getTime() - now);
  }
  if (minus1.getTime() > now) {
    setTimeout(() => gmail.sendReminder(invitation, person, series, startTime, '1 day'),
      minus1.getTime() - now);
  }
}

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
