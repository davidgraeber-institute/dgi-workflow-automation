'use strict';
const { google } = require('googleapis');

function getOAuth() {
  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  );
  client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return client;
}

/**
 * List upcoming Google Calendar events.
 */
async function getCalendarEvents({ days_ahead = 30, query, max_results = 20 }) {
  const cal     = google.calendar({ version: 'v3', auth: getOAuth() });
  const now     = new Date();
  const timeMax = new Date(now.getTime() + days_ahead * 24 * 60 * 60 * 1000);

  const params = {
    calendarId:   'primary',
    timeMin:      now.toISOString(),
    timeMax:      timeMax.toISOString(),
    maxResults:   Math.min(max_results, 50),
    singleEvents: true,
    orderBy:      'startTime',
  };
  if (query) params.q = query;

  try {
    const res = await cal.events.list(params);
    const events = (res.data.items || []).map(e => ({
      id:          e.id,
      title:       e.summary || '(no title)',
      start:       e.start?.dateTime || e.start?.date,
      end:         e.end?.dateTime   || e.end?.date,
      location:    e.location,
      description: (e.description || '').substring(0, 300),
      attendees:   (e.attendees || []).map(a => `${a.displayName || a.email} (${a.responseStatus})`),
      link:        e.htmlLink,
    }));
    return { count: events.length, days_ahead, events };
  } catch (err) {
    console.error('[calendar:list]', err.message);
    return { error: `Calendar fetch failed: ${err.message}` };
  }
}

module.exports = { getCalendarEvents };
