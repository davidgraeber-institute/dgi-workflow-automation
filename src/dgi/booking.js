'use strict';
const airtable  = require('./airtable');
const calendar  = require('./calendar');
const gmail     = require('./gmail');
const trello    = require('./trello');
const wordpress = require('./wordpress');

/**
 * After the team agrees a slot by email and books Google Calendar manually
 * (or via this API), run the full production workflow.
 */
async function confirmRecordingSlot({ invitationId, startTime, endTime, notifySpeaker = true }) {
  if (!invitationId || !startTime) {
    throw new Error('invitationId and startTime are required');
  }

  const invitation = await airtable.getInvitationById(invitationId);
  const person     = await airtable.getPersonById(invitation.fields['Person'][0]);
  const series     = await airtable.getSeriesById(invitation.fields['Series'][0]);

  const end = endTime || new Date(new Date(startTime).getTime() + 90 * 60 * 1000).toISOString();

  const attendees = [
    { email: person.fields.Email, name: person.fields.Name || undefined, organizer: false },
  ];
  if (process.env.GMAIL_SENDER) {
    attendees.push({ email: process.env.GMAIL_SENDER, organizer: true });
  }

  await airtable.updateInvitationStatus(invitation.id, 'Confirmed', {
    'Recording Date': startTime,
  });

  const calEvent = await calendar.createRecordingEvent({
    title:    `${series.fields.Name} — ${person.fields.Name}`,
    start:    startTime,
    end,
    attendees,
    airtableLink: `https://airtable.com/${process.env.DGI_AIRTABLE_BASE_ID}/${invitation.id}`,
    seriesUrl:    series.fields['Website URL'] || '',
  });

  await airtable.updateInvitationStatus(invitation.id, 'Confirmed', {
    'Calendar Event ID': calEvent.id,
  });

  const invitationFresh = await airtable.getInvitationById(invitationId);

  if (notifySpeaker) {
    await gmail.sendConfirmation(invitationFresh, person, series, startTime, calEvent);
  }

  await trello.createProductionCard({
    invitation: invitationFresh, person, series, startTime, calEvent,
  });
  await wordpress.createEventDraft({ invitation: invitationFresh, person, series, startTime });
  scheduleReminders(invitationFresh, person, series, startTime);

  console.log('[booking] confirmed recording for invitation', invitationId);
  return { invitationId, calendarEventId: calEvent.id, htmlLink: calEvent.htmlLink };
}

async function cancelRecordingSlot({ invitationId }) {
  const invitation = await airtable.getInvitationById(invitationId);
  await airtable.updateInvitationStatus(invitation.id, 'Cancelled');

  if (invitation.fields['Calendar Event ID']) {
    await calendar.deleteEvent(invitation.fields['Calendar Event ID']);
  }

  const personName = invitation.fields['Speaker Name'] || 'Speaker';
  await trello.createEscalationCard({
    title:        `Cancellation: ${personName}`,
    description:  'Recording was cancelled by the team. Decide whether to reschedule.',
    invitationId: invitation.id,
  });

  return { invitationId, status: 'Cancelled' };
}

async function rescheduleRecordingSlot({ invitationId, startTime, endTime }) {
  if (!startTime) throw new Error('startTime is required');

  const invitation = await airtable.getInvitationById(invitationId);
  const end = endTime || new Date(new Date(startTime).getTime() + 90 * 60 * 1000).toISOString();

  await airtable.updateInvitationStatus(invitation.id, 'Confirmed', { 'Recording Date': startTime });

  if (invitation.fields['Calendar Event ID']) {
    await calendar.updateEvent(invitation.fields['Calendar Event ID'], { start: startTime, end });
  }

  return { invitationId, recordingDate: startTime };
}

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

module.exports = {
  confirmRecordingSlot,
  cancelRecordingSlot,
  rescheduleRecordingSlot,
};