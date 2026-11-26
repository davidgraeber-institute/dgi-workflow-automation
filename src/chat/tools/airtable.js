'use strict';
const Airtable = require('airtable');

function getBase() {
  return new Airtable({ apiKey: process.env.AIRTABLE_API_KEY })
    .base(process.env.DGI_AIRTABLE_BASE_ID);
}

const TABLES = {
  PEOPLE:      () => process.env.AIRTABLE_PEOPLE_TABLE      || 'People',
  SERIES:      () => process.env.AIRTABLE_SERIES_TABLE      || 'Series',
  INVITATIONS: () => process.env.AIRTABLE_INVITATIONS_TABLE || 'Invitations',
  TALKS:       () => process.env.AIRTABLE_TALKS_TABLE       || 'Public Talks',
};

function fmt(r) {
  return { id: r.id, createdTime: r._rawJson?.createdTime, ...r.fields };
}

// ── People ────────────────────────────────────────────────────────────────────

/**
 * Search people by name and/or email (partial, case-insensitive).
 */
async function searchPeople({ name, email, limit = 10 }) {
  const filters = [];
  if (name)  filters.push(`SEARCH("${name.toLowerCase().replace(/"/g, '')}", LOWER({Name}))`);
  if (email) filters.push(`LOWER({Email}) = "${email.toLowerCase().replace(/"/g, '')}"`);

  const formula = filters.length === 0 ? '' :
                  filters.length === 1 ? filters[0] :
                  `OR(${filters.join(',')})`;

  const opts = { maxRecords: limit };
  if (formula) opts.filterByFormula = formula;

  const records = await getBase()(TABLES.PEOPLE()).select(opts).firstPage();
  return { count: records.length, records: records.map(fmt) };
}

/**
 * Insert a person. Returns { duplicate, existingRecord } if already exists.
 */
async function insertPerson({ name, email, biography, website, social_links }) {
  if (!name) return { error: 'name is required' };

  const base = getBase();

  // Email duplicate check
  if (email) {
    const byEmail = await base(TABLES.PEOPLE()).select({
      filterByFormula: `LOWER({Email}) = "${email.toLowerCase().replace(/"/g, '')}"`,
      maxRecords: 1,
    }).firstPage();
    if (byEmail.length > 0) {
      return { duplicate: true, matchType: 'email', existingRecord: fmt(byEmail[0]) };
    }
  }

  // Name duplicate check
  const byName = await base(TABLES.PEOPLE()).select({
    filterByFormula: `LOWER({Name}) = "${name.toLowerCase().replace(/"/g, '')}"`,
    maxRecords: 1,
  }).firstPage();
  if (byName.length > 0) {
    return { duplicate: true, matchType: 'name', existingRecord: fmt(byName[0]) };
  }

  const fields = { Name: name };
  if (email)        fields.Email         = email;
  if (biography)    fields.Biography     = biography;
  if (website)      fields.Website       = website;
  if (social_links) fields['Social Links'] = social_links;

  const created = await base(TABLES.PEOPLE()).create(fields);
  return { created: true, record: fmt(created) };
}

/**
 * Update any fields on a People record by ID.
 */
async function updatePerson({ id, fields }) {
  if (!id || !fields) return { error: 'id and fields are required' };
  const updated = await getBase()(TABLES.PEOPLE()).update(id, fields);
  return { updated: true, record: fmt(updated) };
}

/**
 * Delete a People record by ID.
 */
async function deletePerson({ id }) {
  if (!id) return { error: 'id is required' };
  await getBase()(TABLES.PEOPLE()).destroy(id);
  return { deleted: true, id };
}

// ── Talks ─────────────────────────────────────────────────────────────────────

/**
 * Get public talks. Optionally filter by person name, status, series name.
 * Does a two-step lookup (People/Series → Talks) for linked fields.
 */
async function getTalks({ person_name, status, series_name, limit = 20 }) {
  const base    = getBase();
  const filters = [];

  if (status) filters.push(`{Status} = "${status}"`);

  if (person_name) {
    const people = await base(TABLES.PEOPLE()).select({
      filterByFormula: `SEARCH("${person_name.toLowerCase().replace(/"/g, '')}", LOWER({Name}))`,
      maxRecords: 10,
    }).firstPage();
    if (people.length === 0) return { count: 0, records: [], message: `No person found matching "${person_name}"` };
    const pf = people.map(p => `FIND("${p.id}", ARRAYJOIN({People}))`);
    filters.push(`OR(${pf.join(',')})`);
  }

  if (series_name) {
    const series = await base(TABLES.SERIES()).select({
      filterByFormula: `SEARCH("${series_name.toLowerCase().replace(/"/g, '')}", LOWER({Name}))`,
      maxRecords: 5,
    }).firstPage();
    if (series.length > 0) {
      const sf = series.map(s => `FIND("${s.id}", ARRAYJOIN({Series}))`);
      filters.push(`OR(${sf.join(',')})`);
    }
  }

  const formula = filters.length > 1 ? `AND(${filters.join(',')})` :
                  filters.length === 1 ? filters[0] : '';

  const opts = {
    maxRecords: limit,
    sort: [{ field: 'Recording Date', direction: 'desc' }],
  };
  if (formula) opts.filterByFormula = formula;

  const records = await base(TABLES.TALKS()).select(opts).firstPage();
  return { count: records.length, records: records.map(fmt) };
}

// ── Invitations ───────────────────────────────────────────────────────────────

/**
 * Get invitations, optionally filtered by email or status.
 */
async function getInvitations({ email, status, limit = 20 }) {
  const base    = getBase();
  const filters = [];

  if (status) filters.push(`{Status} = "${status}"`);

  if (email) {
    const people = await base(TABLES.PEOPLE()).select({
      filterByFormula: `LOWER({Email}) = "${email.toLowerCase().replace(/"/g, '')}"`,
      maxRecords: 1,
    }).firstPage();
    if (people.length === 0) return { count: 0, records: [], message: `No person found with email "${email}"` };
    filters.push(`FIND("${people[0].id}", ARRAYJOIN({Person}))`);
  }

  const formula = filters.length > 1 ? `AND(${filters.join(',')})` :
                  filters.length === 1 ? filters[0] : '';
  const opts = { maxRecords: limit };
  if (formula) opts.filterByFormula = formula;

  const records = await base(TABLES.INVITATIONS()).select(opts).firstPage();
  return { count: records.length, records: records.map(fmt) };
}

/**
 * Create a new invitation.
 */
async function createInvitation({ person_id, series_id, proposed_topic }) {
  if (!person_id) return { error: 'person_id is required' };
  const fields = { Person: [person_id], Status: 'Pending' };
  if (series_id)      fields.Series           = [series_id];
  if (proposed_topic) fields['Proposed Topic'] = proposed_topic;
  const created = await getBase()(TABLES.INVITATIONS()).create(fields);
  return { created: true, record: fmt(created) };
}

/**
 * Generic record update — any table.
 */
async function updateRecord({ table, id, fields }) {
  if (!table || !id || !fields) return { error: 'table, id, and fields are required' };
  const updated = await getBase()(table).update(id, fields);
  return { updated: true, record: fmt(updated) };
}

/**
 * Generic record delete — any table.
 */
async function deleteRecord({ table, id }) {
  if (!table || !id) return { error: 'table and id are required' };
  await getBase()(table).destroy(id);
  return { deleted: true, id };
}

module.exports = {
  searchPeople,
  insertPerson,
  updatePerson,
  deletePerson,
  getTalks,
  getInvitations,
  createInvitation,
  updateRecord,
  deleteRecord,
};
