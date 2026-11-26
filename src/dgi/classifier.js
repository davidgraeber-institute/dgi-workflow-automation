'use strict';
const OpenAI = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

/**
 * Email classification labels.
 * The AI must return exactly one of these.
 */
const LABELS = {
  ACCEPT:         'accept',         // Speaker agrees to participate
  DECLINE:        'decline',        // Speaker declines
  RESCHEDULE:     'reschedule',     // Speaker wants a different time
  QUESTION:       'question',       // Speaker has a question we might answer with a template
  MATERIALS_SENT: 'materials_sent', // Speaker is sending their bio/photo/links
  OUT_OF_OFFICE:  'out_of_office',  // Auto-reply / OOO message
  UNKNOWN:        'unknown',        // Anything else → escalate to human
};

const SYSTEM_PROMPT = `You are an email classification assistant for the David Graeber Institute.
You are reading replies to invitations for recorded public conversations (Public Talks).

Classify the email into EXACTLY one of these labels:
- accept        : Speaker clearly agrees to participate or confirms availability
- decline       : Speaker clearly declines or is not available
- reschedule    : Speaker wants to change the time / their booking
- question      : Speaker has a specific question about the event (logistics, format, topic etc.)
- materials_sent: Speaker is sharing their biography, photo, links, or conversation title
- out_of_office : This is an automated out-of-office or vacation reply
- unknown       : Anything else, ambiguous replies, or sensitive/editorial issues

Respond with a JSON object only:
{
  "label": "<one of the labels above>",
  "confidence": <0.0 to 1.0>,
  "summary": "<one sentence: what the email is about>",
  "escalate": <true if human should review even if label is known>
}

Do not explain or add prose. Output valid JSON only.`;

/**
 * Classify an incoming email reply.
 *
 * @param {object} opts
 * @param {string} opts.subject     - Email subject line
 * @param {string} opts.body        - Plain-text body
 * @param {string} opts.senderName  - Sender display name
 * @param {string} opts.seriesName  - Which DGI series this invitation was for
 * @param {string} opts.topic       - Proposed conversation topic (optional)
 * @returns {Promise<{label, confidence, summary, escalate}>}
 */
async function classifyEmail({ subject, body, senderName, seriesName, topic }) {
  const userContent = [
    `Series: ${seriesName || 'DGI Public Talks'}`,
    topic ? `Proposed topic: ${topic}` : '',
    `From: ${senderName || 'Speaker'}`,
    `Subject: ${subject || '(no subject)'}`,
    '---',
    (body || '').slice(0, 2000), // cap at 2000 chars
  ].filter(Boolean).join('\n');

  let result;
  try {
    const completion = await openai.chat.completions.create({
      model:       'gpt-4o-mini',
      max_tokens:  200,
      temperature: 0,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user',   content: userContent },
      ],
    });

    result = JSON.parse(completion.choices[0].message.content.trim());
  } catch (err) {
    console.error('[classifier] OpenAI error or JSON parse fail:', err.message);
    return { label: LABELS.UNKNOWN, confidence: 0, summary: 'Classification failed', escalate: true };
  }

  // Safety: validate label
  if (!Object.values(LABELS).includes(result.label)) {
    result.label   = LABELS.UNKNOWN;
    result.escalate = true;
  }

  // Always escalate if confidence is low
  if (result.confidence < 0.75) result.escalate = true;

  console.log(`[classifier] label="${result.label}" confidence=${result.confidence} escalate=${result.escalate}`);
  return result;
}

module.exports = { classifyEmail, LABELS };
