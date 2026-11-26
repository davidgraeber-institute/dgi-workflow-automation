'use strict';
const axios = require('axios');

const BASE = 'https://api.trello.com/1';
const AUTH = () => ({ key: process.env.TRELLO_API_KEY, token: process.env.TRELLO_TOKEN });

async function trelloPost(path, data) {
  const res = await axios.post(`${BASE}${path}`, { ...AUTH(), ...data });
  return res.data;
}

// ── Create escalation card (AI can't handle — needs human) ────────────────────
async function createEscalationCard({ title, description, invitationId }) {
  const listId = process.env.TRELLO_NEEDS_HUMAN_LIST_ID;
  if (!listId) { console.warn('[trello] TRELLO_NEEDS_HUMAN_LIST_ID not set'); return; }

  const airtableUrl = invitationId
    ? `https://airtable.com/${process.env.DGI_AIRTABLE_BASE_ID}/${invitationId}`
    : '';

  const card = await trelloPost('/cards', {
    idList: listId,
    name:   title,
    desc:   [description || '', airtableUrl ? `\nAirtable: ${airtableUrl}` : ''].join('\n').trim(),
  });

  console.log('[trello] escalation card created:', card.id, title);
  return card;
}

// ── Create production card (for recording + post-production team) ─────────────
async function createProductionCard({ invitation, person, series, startTime, calEvent }) {
  const listId = process.env.TRELLO_PRODUCTION_LIST_ID;
  if (!listId) { console.warn('[trello] TRELLO_PRODUCTION_LIST_ID not set'); return; }

  const dateStr = new Date(startTime).toLocaleString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  });

  const desc = [
    `**Series:** ${series.fields.Name}`,
    `**Speaker:** ${person.fields.Name}`,
    `**Date:** ${dateStr}`,
    calEvent?.htmlLink ? `**Calendar:** ${calEvent.htmlLink}` : '',
    invitation.fields['Recording Link'] ? `**Recording link:** ${invitation.fields['Recording Link']}` : '',
    `**Airtable:** https://airtable.com/${process.env.DGI_AIRTABLE_BASE_ID}/${invitation.id}`,
  ].filter(Boolean).join('\n');

  const card = await trelloPost('/cards', {
    idList:  listId,
    name:    `🎙 ${series.fields.Name} — ${person.fields.Name}`,
    desc,
    due:     startTime,
  });

  console.log('[trello] production card created:', card.id);
  return card;
}

// ── Create approval card (website draft / newsletter ready for review) ─────────
async function createApprovalCard({ title, description, links }) {
  const listId = process.env.TRELLO_APPROVAL_LIST_ID;
  if (!listId) { console.warn('[trello] TRELLO_APPROVAL_LIST_ID not set'); return; }

  const linkLines = (links || []).map(l => `${l.label}: ${l.url}`).join('\n');
  const card = await trelloPost('/cards', {
    idList: listId,
    name:   `✅ Review: ${title}`,
    desc:   [description || '', linkLines].filter(Boolean).join('\n\n'),
  });

  console.log('[trello] approval card created:', card.id);
  return card;
}

module.exports = { createEscalationCard, createProductionCard, createApprovalCard };
