'use strict';
const axios  = require('axios');
const OpenAI = require('openai');
const trello = require('./trello');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

function wpAuth() {
  const token = Buffer.from(
    `${process.env.WP_USERNAME}:${process.env.WP_APP_PASSWORD}`
  ).toString('base64');
  return { Authorization: `Basic ${token}`, 'Content-Type': 'application/json' };
}

// ── Generate and post a draft event page ─────────────────────────────────────
async function createEventDraft({ invitation, person, series, startTime }) {
  const dateStr = new Date(startTime).toLocaleString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  });

  // Generate description with OpenAI
  const description = await generateEventDescription({
    speakerName:  person.fields.Name,
    speakerBio:   person.fields.Biography || '',
    seriesName:   series.fields.Name,
    seriesDesc:   series.fields.Description || '',
    topic:        invitation.fields['Proposed Topic'] || '',
  });

  // Post draft to WordPress
  const postData = {
    title:   `${series.fields.Name}: ${person.fields.Name}`,
    content: description,
    status:  'draft',
    // Custom fields / meta — adjust to your DGI theme
    meta: {
      event_date:        startTime,
      event_series:      series.fields.Name,
      event_speaker:     person.fields.Name,
      event_speaker_bio: person.fields.Biography || '',
    },
  };

  let wpPost = null;
  try {
    const res = await axios.post(
      `${process.env.WP_API_URL}/posts`,
      postData,
      { headers: wpAuth() }
    );
    wpPost = res.data;
    console.log('[wordpress] draft created:', wpPost.id, wpPost.link);
  } catch (err) {
    console.error('[wordpress] failed to create draft:', err.response?.data || err.message);
  }

  // Create Trello approval card
  await trello.createApprovalCard({
    title:       `${series.fields.Name} — ${person.fields.Name} (${dateStr})`,
    description: 'Website draft and newsletter ready for review.',
    links: [
      wpPost ? { label: 'WordPress draft', url: wpPost.link || `${process.env.WP_API_URL.replace('/wp-json/wp/v2','')}/wp-admin/post.php?post=${wpPost.id}&action=edit` } : null,
    ].filter(Boolean),
  });

  return wpPost;
}

// ── OpenAI event description generator ───────────────────────────────────────
async function generateEventDescription({ speakerName, speakerBio, seriesName, seriesDesc, topic }) {
  const prompt = [
    `Write a short, engaging public event description (150–200 words) for a DGI Public Talks recording.`,
    `Series: ${seriesName}`,
    seriesDesc ? `Series description: ${seriesDesc}` : '',
    `Speaker: ${speakerName}`,
    speakerBio ? `Speaker bio: ${speakerBio}` : '',
    topic ? `Proposed topic: ${topic}` : '',
    `Tone: intellectual, warm, accessible. Do not mention dates or times. Write in third person.`,
  ].filter(Boolean).join('\n');

  const res = await openai.chat.completions.create({
    model:       'gpt-4o-mini',
    max_tokens:  400,
    temperature: 0.7,
    messages: [{ role: 'user', content: prompt }],
  });

  return res.choices[0].message.content.trim();
}

module.exports = { createEventDraft };
