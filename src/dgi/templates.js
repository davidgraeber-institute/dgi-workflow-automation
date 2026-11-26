'use strict';

/**
 * Approved email templates for DGI Public Talks automation.
 * These are the ONLY messages the AI agent sends automatically.
 * All other communication goes to Trello for human handling.
 */

/**
 * Initial invitation email.
 * Personalised per series and participant.
 */
function invitationEmail({ personName, seriesName, seriesDescription, hostName, calLink, topic }) {
  return {
    subject: `Invitation: ${seriesName}${topic ? ` — ${topic}` : ''}`,
    body: `Dear ${personName},

I am writing on behalf of the David Graeber Institute to invite you to participate in our ${seriesName} series.

${seriesDescription || ''}

${topic ? `We were thinking your contribution might focus on: ${topic}\n\n` : ''}We would be delighted if you could join ${hostName || 'our host'} for a recorded conversation at a time that suits you.

To select a convenient recording slot, please use this link:
${calLink}

The slots are displayed in your local time zone. The recording typically takes around 60–90 minutes.

If you have any questions or would prefer to arrange a different time, please do not hesitate to reply to this email.

With warm regards,
DGI Public Talks`,
  };
}

/**
 * Booking confirmation email sent after a slot is selected.
 */
function confirmationEmail({ personName, seriesName, startTime, calEventLink, recordingLink }) {
  const dateStr = new Date(startTime).toLocaleString('en-GB', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  });
  return {
    subject: `Confirmed: ${seriesName} recording — ${dateStr}`,
    body: `Dear ${personName},

Your recording for ${seriesName} is now confirmed.

Date and time: ${dateStr}
${calEventLink ? `Calendar event: ${calEventLink}\n` : ''}${recordingLink ? `Recording link: ${recordingLink}\n` : ''}
We will send you a reminder one week before and one day before the recording.

If you need to reschedule or have any questions, please reply to this email.

Looking forward to our conversation,
DGI Public Talks`,
  };
}

/**
 * Reminder email (sent 7 days and 1 day before recording).
 */
function reminderEmail({ personName, seriesName, startTime, recordingLink, daysLabel }) {
  const dateStr = new Date(startTime).toLocaleString('en-GB', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  });
  return {
    subject: `Reminder (${daysLabel}): ${seriesName} — ${dateStr}`,
    body: `Dear ${personName},

This is a friendly reminder that your ${seriesName} recording is coming up ${daysLabel}.

Date and time: ${dateStr}
${recordingLink ? `Recording link: ${recordingLink}\n` : ''}
Please let us know if anything has changed.

Best wishes,
DGI Public Talks`,
  };
}

/**
 * Materials request — sent if bio/photo/links are missing after confirmation.
 */
function materialsRequestEmail({ personName, missingItems, formLink }) {
  const itemList = missingItems.map(i => `  • ${i}`).join('\n');
  return {
    subject: 'A short request before your DGI recording',
    body: `Dear ${personName},

Thank you for confirming your recording with the David Graeber Institute.

To help us prepare your event page and introduction, we would be grateful if you could provide:

${itemList}

You can submit everything through this short form:
${formLink}

If we already have all your details on file, please disregard this message.

Thank you very much,
DGI Public Talks`,
  };
}

/**
 * Decline acknowledgement — sent when speaker declines.
 */
function declineAckEmail({ personName }) {
  return {
    subject: 'Re: DGI Public Talks Invitation',
    body: `Dear ${personName},

Thank you for your reply. We completely understand, and we hope to have the opportunity to work together in the future.

With warm regards,
DGI Public Talks`,
  };
}

module.exports = {
  invitationEmail,
  confirmationEmail,
  reminderEmail,
  materialsRequestEmail,
  declineAckEmail,
};
