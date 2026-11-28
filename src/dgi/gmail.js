'use strict';
const { google }   = require('googleapis');
const { isEmailProcessed, markEmailProcessed, saveWatchState, getWatchState } = require('../db');
const { classifyEmail, LABELS } = require('./classifier');
const templates    = require('./templates');
const airtable     = require('./airtable');
const trello       = require('./trello');

// ── OAuth2 client ─────────────────────────────────────────────────────────────
function getOAuthClient() {
  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  );
  client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return client;
}

function getGmail() {
  return google.gmail({ version: 'v1', auth: getOAuthClient() });
}

// ── Gmail push watch ──────────────────────────────────────────────────────────
/**
 * Register (or re-register) a Gmail push notification watch.
 * Must be renewed every ≤ 7 days. We cron this every 6 days.
 */
async function registerWatch() {
  const gmail = getGmail();
  const res = await gmail.users.watch({
    userId: 'me',
    requestBody: {
      topicName: process.env.GMAIL_PUBSUB_TOPIC,
      labelIds:  ['INBOX'],
    },
  });
  saveWatchState(res.data.historyId, res.data.expiration);
  console.log('[gmail] watch registered, historyId:', res.data.historyId, 'expires:', new Date(Number(res.data.expiration)).toISOString());
}

async function renewWatch() {
  return registerWatch();
}

// ── Process new messages ──────────────────────────────────────────────────────
/**
 * Called when Gmail Pub/Sub fires. Fetches messages since last known historyId.
 */
async function processNewMessages(newHistoryId) {
  const gmail   = getGmail();
  const state   = getWatchState();
  const sinceId = state?.history_id || newHistoryId;

  let historyRes;
  try {
    historyRes = await gmail.users.history.list({
      userId:        'me',
      startHistoryId: sinceId,
      historyTypes:  ['messageAdded'],
      labelId:       'INBOX',
    });
  } catch (err) {
    // historyId too old — just save new one and return
    if (err.code === 404) {
      saveWatchState(newHistoryId, Date.now() + 7 * 24 * 60 * 60 * 1000);
      return;
    }
    throw err;
  }

  // Save new historyId
  saveWatchState(newHistoryId, Date.now() + 7 * 24 * 60 * 60 * 1000);

  const histories = historyRes.data.history || [];
  for (const h of histories) {
    for (const added of (h.messagesAdded || [])) {
      await processMessage(added.message.id).catch(err =>
        console.error('[gmail] error processing message', added.message.id, err.message)
      );
    }
  }
}

async function processMessage(messageId) {
  if (isEmailProcessed(messageId)) return;

  const gmail = getGmail();
  const msgRes = await gmail.users.messages.get({
    userId: 'me', id: messageId, format: 'full',
  });

  const msg      = msgRes.data;
  const headers  = msg.payload?.headers || [];
  const subject  = getHeader(headers, 'Subject');
  const from     = getHeader(headers, 'From');
  const threadId = msg.threadId;

  // Skip messages sent by us
  const senderEmail = extractEmail(from);
  if (senderEmail === process.env.GMAIL_SENDER) return;

  // Find the matching invitation
  const invitation = await airtable.findInvitationByEmail(senderEmail);
  if (!invitation) {
    console.log('[gmail] no invitation found for', senderEmail, '— ignoring');
    return;
  }

  const body       = extractBody(msg.payload);
  const person     = await airtable.getPersonById(invitation.fields['Person'][0]);
  const series     = await airtable.getSeriesById(invitation.fields['Series'][0]);
  const senderName = person?.fields?.Name || extractDisplayName(from);

  // Classify the email
  const classification = await classifyEmail({
    subject,
    body,
    senderName,
    seriesName: series?.fields?.Name || '',
    topic:      invitation.fields['Proposed Topic'] || '',
  });

  markEmailProcessed(messageId, classification.label);

  // Route based on label
  if (classification.escalate || classification.label === LABELS.UNKNOWN || classification.label === LABELS.QUESTION) {
    await trello.createEscalationCard({
      title:        `Reply from ${senderName}: ${classification.summary}`,
      description:  `Label: ${classification.label}\nSubject: ${subject}\n\n${body.slice(0, 1000)}`,
      invitationId: invitation.id,
    });
    await airtable.updateInvitationStatus(invitation.id, 'Needs Human Review');
    return;
  }

  if (classification.label === LABELS.ACCEPT) {
    await airtable.updateInvitationStatus(invitation.id, 'Accepted');
    await trello.createEscalationCard({
      title:        `Speaker accepted — schedule recording: ${senderName}`,
      description:  [
        `${senderName} accepted the invitation.`,
        'Coordinate date/time by email, book Google Calendar, then call',
        'POST /api/invitations/confirm-recording with invitationId + startTime',
        '(or use n8n / internal tool).',
        '',
        `Airtable invitation: ${invitation.id}`,
      ].join('\n'),
      invitationId: invitation.id,
    });

  } else if (classification.label === LABELS.DECLINE) {
    const { subject: s, body: b } = templates.declineAckEmail({ personName: senderName });
    await sendReply(threadId, s, b, senderEmail, senderName);
    await airtable.updateInvitationStatus(invitation.id, 'Declined');

  } else if (classification.label === LABELS.RESCHEDULE) {
    // Create Trello card for human to manage rescheduling
    await trello.createEscalationCard({
      title:        `Reschedule request: ${senderName}`,
      description:  `${senderName} wants to reschedule.\n\nSubject: ${subject}\n\n${body.slice(0, 500)}`,
      invitationId: invitation.id,
    });
    await airtable.updateInvitationStatus(invitation.id, 'Rescheduling');

  } else if (classification.label === LABELS.OUT_OF_OFFICE) {
    // Log but do nothing
    console.log('[gmail] out-of-office from', senderEmail);

  } else if (classification.label === LABELS.MATERIALS_SENT) {
    // Acknowledge and hand to human to verify materials
    await trello.createEscalationCard({
      title:        `Materials received from ${senderName}`,
      description:  `Speaker has sent materials. Please verify and add to Airtable.\n\nSubject: ${subject}\n\n${body.slice(0, 500)}`,
      invitationId: invitation.id,
    });
  }
}

// ── Send invitation ───────────────────────────────────────────────────────────
async function sendInvitation(invitationId) {
  const invitation = await airtable.getInvitationById(invitationId);
  const person     = await airtable.getPersonById(invitation.fields['Person'][0]);
  const series     = await airtable.getSeriesById(invitation.fields['Series'][0]);

  const { subject, body } = templates.invitationEmail({
    personName:        person.fields.Name,
    seriesName:        series.fields.Name,
    seriesDescription: series.fields.Description || '',
    hostName:          series.fields['Host Name'] || '',
    topic:             invitation.fields['Proposed Topic'] || '',
  });

  await sendEmail(person.fields.Email, person.fields.Name, subject, body);
  await airtable.updateInvitationStatus(invitationId, 'Sent', { 'Invitation Date': new Date().toISOString() });
  console.log('[gmail] invitation sent to', person.fields.Email);
}

// ── Send confirmation ─────────────────────────────────────────────────────────
async function sendConfirmation(invitation, person, series, startTime, calEvent) {
  const { subject, body } = templates.confirmationEmail({
    personName:   person.fields.Name,
    seriesName:   series.fields.Name,
    startTime,
    calEventLink: calEvent?.htmlLink || '',
    recordingLink: invitation.fields['Recording Link'] || '',
  });
  await sendEmail(person.fields.Email, person.fields.Name, subject, body);
}

// ── Send reminder ─────────────────────────────────────────────────────────────
async function sendReminder(invitation, person, series, startTime, daysLabel) {
  const { subject, body } = templates.reminderEmail({
    personName:    person.fields.Name,
    seriesName:    series.fields.Name,
    startTime,
    recordingLink: invitation.fields['Recording Link'] || '',
    daysLabel,
  });
  await sendEmail(person.fields.Email, person.fields.Name, subject, body);
}

// ── Low-level send helpers ────────────────────────────────────────────────────
async function sendEmail(toEmail, toName, subject, bodyText) {
  const gmail   = getGmail();
  const from    = `DGI Public Talks <${process.env.GMAIL_SENDER}>`;
  const to      = toName ? `${toName} <${toEmail}>` : toEmail;
  const raw     = makeRaw(from, to, subject, bodyText);

  await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
  console.log('[gmail] sent to', toEmail, '|', subject);
}

async function sendReply(threadId, subject, bodyText, toEmail, toName) {
  const gmail = getGmail();
  const from  = `DGI Public Talks <${process.env.GMAIL_SENDER}>`;
  const to    = toName ? `${toName} <${toEmail}>` : toEmail;
  const raw   = makeRaw(from, to, subject, bodyText);

  await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw, threadId },
  });
}

// ── Utilities ─────────────────────────────────────────────────────────────────
function makeRaw(from, to, subject, body) {
  const msg = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'Content-Type: text/plain; charset=utf-8',
    'MIME-Version: 1.0',
    '',
    body,
  ].join('\r\n');
  return Buffer.from(msg).toString('base64url');
}

function getHeader(headers, name) {
  return headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';
}

function extractEmail(from) {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

function extractDisplayName(from) {
  const m = from.match(/^(.+?)\s*</);
  return m ? m[1].trim().replace(/^"(.*)"$/, '$1') : from;
}

function extractBody(payload) {
  if (!payload) return '';
  if (payload.body?.data) return Buffer.from(payload.body.data, 'base64').toString('utf8');
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data)
        return Buffer.from(part.body.data, 'base64').toString('utf8');
    }
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  return '';
}

module.exports = { registerWatch, renewWatch, processNewMessages, sendInvitation, sendConfirmation, sendReminder };
