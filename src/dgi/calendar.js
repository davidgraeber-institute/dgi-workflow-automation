'use strict';
const { google } = require('googleapis');
const crypto     = require('crypto');

function getOAuth() {
  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  );
  client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return client;
}

function getCal() {
  return google.calendar({ version: 'v3', auth: getOAuth() });
}

// ── Create recording event ────────────────────────────────────────────────────
async function createRecordingEvent({ title, start, end, attendees, airtableLink, seriesUrl, recordingLink }) {
  const cal = getCal();

  const gcalAttendees = (attendees || []).map(a => ({
    email:       a.email,
    displayName: a.name || undefined,
    organizer:   a.organizer || false,
  }));

  const description = [
    seriesUrl     ? `Series page: ${seriesUrl}` : '',
    airtableLink  ? `Airtable record: ${airtableLink}` : '',
    recordingLink ? `Recording link: ${recordingLink}` : '',
  ].filter(Boolean).join('\n');

  const event = {
    summary:     title,
    description,
    start:       { dateTime: new Date(start).toISOString(), timeZone: 'UTC' },
    end:         { dateTime: new Date(end || new Date(start).getTime() + 90 * 60 * 1000).toISOString(), timeZone: 'UTC' },
    attendees:   gcalAttendees,
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'email', minutes: 7 * 24 * 60 },
        { method: 'popup', minutes: 60 },
      ],
    },
  };

  const res = await cal.events.insert({
    calendarId:  'primary',
    requestBody: event,
    sendUpdates: 'all',
  });

  console.log('[calendar] event created:', res.data.id, title);
  return res.data;
}

// ── Update event (rescheduling) ───────────────────────────────────────────────
async function updateEvent(eventId, { start, end }) {
  const cal = getCal();
  const res = await cal.events.patch({
    calendarId:  'primary',
    eventId,
    requestBody: {
      start: { dateTime: new Date(start).toISOString(), timeZone: 'UTC' },
      end:   { dateTime: new Date(end || new Date(start).getTime() + 90 * 60 * 1000).toISOString(), timeZone: 'UTC' },
    },
    sendUpdates: 'all',
  });
  return res.data;
}

// ── Delete event (cancellation) ───────────────────────────────────────────────
async function deleteEvent(eventId) {
  const cal = getCal();
  await cal.events.delete({ calendarId: 'primary', eventId, sendUpdates: 'all' });
  console.log('[calendar] event deleted:', eventId);
}

// ── Verify Cal.com webhook signature ─────────────────────────────────────────
function verifyCalcomSignature(signatureHeader, rawBody) {
  if (!process.env.CALCOM_WEBHOOK_SECRET) return true; // skip if not configured
  const expected = crypto
    .createHmac('sha256', process.env.CALCOM_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');
  return signatureHeader === `sha256=${expected}`;
}

module.exports = { createRecordingEvent, updateEvent, deleteEvent, verifyCalcomSignature };
