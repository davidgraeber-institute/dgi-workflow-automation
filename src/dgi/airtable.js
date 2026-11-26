'use strict';
const Airtable = require('airtable');

const base = new Airtable({ apiKey: process.env.AIRTABLE_API_KEY })
  .base(process.env.DGI_AIRTABLE_BASE_ID);

const TABLES = {
  PEOPLE:      process.env.AIRTABLE_PEOPLE_TABLE      || 'People',
  SERIES:      process.env.AIRTABLE_SERIES_TABLE      || 'Series',
  INVITATIONS: process.env.AIRTABLE_INVITATIONS_TABLE || 'Invitations',
  TALKS:       process.env.AIRTABLE_TALKS_TABLE       || 'Public Talks',
};

// ── Generic helpers ───────────────────────────────────────────────────────────
function table(name) {
  return base(name);
}

async function getById(tableName, id) {
  return table(tableName).find(id);
}

async function findWhere(tableName, formula) {
  const records = await table(tableName).select({
    filterByFormula: formula,
    maxRecords: 1,
  }).firstPage();
  return records[0] || null;
}

// ── People ────────────────────────────────────────────────────────────────────
async function getPersonById(id) {
  return getById(TABLES.PEOPLE, id);
}

async function findPersonByEmail(email) {
  return findWhere(TABLES.PEOPLE, `LOWER({Email}) = "${email.toLowerCase()}"`);
}

async function checkMissingMaterials(personId) {
  const person = await getById(TABLES.PEOPLE, personId);
  const f      = person.fields;
  const missing = [];
  if (!f.Biography || f.Biography.trim().length < 20) missing.push('Short biography');
  if (!f.Photo || f.Photo.length === 0)                missing.push('Photograph (for publication)');
  if (!f.Website && !f['Social Links'])                missing.push('Website or social media links');
  return missing;
}

// ── Series ────────────────────────────────────────────────────────────────────
async function getSeriesById(id) {
  return getById(TABLES.SERIES, id);
}

// ── Invitations ───────────────────────────────────────────────────────────────
async function getInvitationById(id) {
  return getById(TABLES.INVITATIONS, id);
}

async function findInvitationByEmail(email) {
  // Find latest open invitation for this email (Person linked record)
  const person = await findPersonByEmail(email);
  if (!person) return null;
  return findWhere(
    TABLES.INVITATIONS,
    `AND(FIND("${person.id}", ARRAYJOIN({Person})), NOT({Status} = "Confirmed"), NOT({Status} = "Declined"))`
  );
}

async function findInvitationByCalcomUid(uid) {
  return findWhere(TABLES.INVITATIONS, `{Cal.com Booking UID} = "${uid}"`);
}

async function updateInvitationStatus(id, status, extraFields = {}) {
  return table(TABLES.INVITATIONS).update(id, { Status: status, ...extraFields });
}

// ── Public Talks ──────────────────────────────────────────────────────────────
async function createTalk({ invitationId, personId, seriesId, title, recordingDate }) {
  return table(TABLES.TALKS).create({
    Title:          title,
    'Invitation':   [invitationId],
    'People':       [personId],
    'Series':       [seriesId],
    'Recording Date': recordingDate,
    'Status':       'Scheduled',
  });
}

module.exports = {
  getPersonById,
  findPersonByEmail,
  checkMissingMaterials,
  getSeriesById,
  getInvitationById,
  findInvitationByEmail,
  findInvitationByCalcomUid,
  updateInvitationStatus,
  createTalk,
};
