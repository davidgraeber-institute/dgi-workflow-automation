'use strict';
const Anthropic = require('@anthropic-ai/sdk');

const airtable = require('./tools/airtable');
const wp       = require('./tools/wordpress');
const youtube  = require('./tools/youtube');
const calendar = require('./tools/calendar');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const MODEL   = process.env.CLAUDE_MODEL || 'claude-3-5-sonnet-20241022';
const MAX_TOOL_ROUNDS = 6; // prevent infinite loops

// ── System prompt ──────────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are the DGI (David Graeber Institute) internal assistant.
You help the team manage speakers, public talks, WordPress posts, YouTube videos, and Google Calendar.

Your Airtable workspace has these tables:
- **People** — speakers and contacts (Name, Email, Biography, Website, Social Links, Photo)
- **Series** — talk series (Name, Description, Website URL)
- **Invitations** — speaker invitations (Person, Series, Status, Proposed Topic, Recording Date)
- **Public Talks** — recorded/scheduled talks (Title, People, Series, Status, Recording Date)

Statuses for Invitations: Pending, Confirmed, Declined, Cancelled
Statuses for Public Talks: Scheduled, Recorded, Published, Cancelled

## Behaviour rules
1. **Duplicate checks are automatic** — insertPerson always checks. If a duplicate is found, clearly report it and ask if the user wants to update the existing record instead.
2. **Confirm before deleting** — always ask for confirmation before calling any delete tool.
3. **Be concise** — use bullet lists or markdown tables for multiple records.
4. **Dates** — today is ${new Date().toDateString()}.
5. **If a tool returns an error** — explain what went wrong and suggest a fix.
6. **Chain tools when needed** — e.g., to add a talk for a person, first search for the person, then create the invitation.
7. **YouTube and Calendar** may not be configured — handle gracefully if they return a config error.

Always respond in a helpful, professional tone. Use markdown for formatting.`;

// ── Tool definitions (sent to Claude) ─────────────────────────────────────────
const TOOLS = [
  {
    name:        'search_people',
    description: 'Search Airtable People table by name and/or email. Use for looking up speakers or contacts.',
    input_schema: {
      type: 'object',
      properties: {
        name:  { type: 'string', description: 'Name or partial name to search for (case-insensitive)' },
        email: { type: 'string', description: 'Exact email address to look up' },
        limit: { type: 'number', description: 'Max results to return (default 10)' },
      },
    },
  },
  {
    name:        'insert_person',
    description: 'Add a new person/speaker to Airtable. Automatically checks for duplicates by email and name first.',
    input_schema: {
      type:     'object',
      required: ['name'],
      properties: {
        name:         { type: 'string', description: "Person's full name" },
        email:        { type: 'string', description: "Person's email address" },
        biography:    { type: 'string', description: 'Short biography' },
        website:      { type: 'string', description: 'Website URL' },
        social_links: { type: 'string', description: 'Social media links' },
      },
    },
  },
  {
    name:        'update_person',
    description: 'Update fields of an existing person in Airtable. Use the Airtable record ID (starts with "rec").',
    input_schema: {
      type:     'object',
      required: ['id', 'fields'],
      properties: {
        id:     { type: 'string', description: 'Airtable record ID (e.g. recABCDEF123)' },
        fields: { type: 'object', description: 'Key-value pairs of fields to update, e.g. { "Email": "new@email.com" }' },
      },
    },
  },
  {
    name:        'delete_person',
    description: 'Delete a person from Airtable. Only call this AFTER the user has explicitly confirmed the deletion.',
    input_schema: {
      type:     'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Airtable record ID of the person to delete' },
      },
    },
  },
  {
    name:        'get_talks',
    description: 'Get public talks from Airtable. Can filter by person name, status, or series name.',
    input_schema: {
      type: 'object',
      properties: {
        person_name:  { type: 'string',  description: 'Filter by speaker name' },
        status:       { type: 'string',  description: 'Filter by status: Scheduled, Recorded, Published, Cancelled' },
        series_name:  { type: 'string',  description: 'Filter by series name' },
        limit:        { type: 'number',  description: 'Max results (default 20)' },
      },
    },
  },
  {
    name:        'get_invitations',
    description: 'Get speaker invitations from Airtable. Can filter by email or status.',
    input_schema: {
      type: 'object',
      properties: {
        email:  { type: 'string', description: "Filter by speaker's email address" },
        status: { type: 'string', description: 'Filter by status: Pending, Confirmed, Declined, Cancelled' },
        limit:  { type: 'number', description: 'Max results (default 20)' },
      },
    },
  },
  {
    name:        'create_invitation',
    description: 'Create a new speaker invitation in Airtable.',
    input_schema: {
      type:     'object',
      required: ['person_id'],
      properties: {
        person_id:      { type: 'string', description: 'Airtable record ID of the person (speaker)' },
        series_id:      { type: 'string', description: 'Airtable record ID of the talk series' },
        proposed_topic: { type: 'string', description: 'Proposed talk topic' },
      },
    },
  },
  {
    name:        'update_record',
    description: 'Update any Airtable record in any table by its ID.',
    input_schema: {
      type:     'object',
      required: ['table', 'id', 'fields'],
      properties: {
        table:  { type: 'string', description: 'Table name: People, Series, Invitations, or "Public Talks"' },
        id:     { type: 'string', description: 'Airtable record ID' },
        fields: { type: 'object', description: 'Fields to update as key-value pairs' },
      },
    },
  },
  {
    name:        'delete_record',
    description: 'Delete any Airtable record. Only call AFTER user has confirmed.',
    input_schema: {
      type:     'object',
      required: ['table', 'id'],
      properties: {
        table: { type: 'string', description: 'Table name' },
        id:    { type: 'string', description: 'Airtable record ID' },
      },
    },
  },
  {
    name:        'get_wp_posts',
    description: 'Get WordPress posts. Can filter by author name, search term, category, or status.',
    input_schema: {
      type: 'object',
      properties: {
        author_name: { type: 'string', description: 'Filter posts by this author name' },
        search:      { type: 'string', description: 'Search keyword in title/content' },
        category:    { type: 'string', description: 'Category name or slug to filter by' },
        status:      { type: 'string', description: 'Post status: publish (default), draft, or all' },
        per_page:    { type: 'number', description: 'Results per page (default 10)' },
        page:        { type: 'number', description: 'Page number (default 1)' },
      },
    },
  },
  {
    name:        'count_wp_posts',
    description: 'Count how many WordPress posts exist, optionally filtered by author name and status.',
    input_schema: {
      type: 'object',
      properties: {
        author_name: { type: 'string', description: 'Count posts by this author' },
        status:      { type: 'string', description: 'Post status: publish (default), draft, or all' },
      },
    },
  },
  {
    name:        'get_youtube_videos',
    description: 'Search the DGI YouTube channel for videos/talks.',
    input_schema: {
      type: 'object',
      properties: {
        query:       { type: 'string', description: 'Search query (speaker name, topic, etc.)' },
        max_results: { type: 'number', description: 'Max results to return (default 10, max 50)' },
      },
    },
  },
  {
    name:        'get_calendar_events',
    description: 'List upcoming Google Calendar events.',
    input_schema: {
      type: 'object',
      properties: {
        days_ahead:  { type: 'number', description: 'How many days ahead to look (default 30)' },
        query:       { type: 'string', description: 'Optional search term in event titles' },
        max_results: { type: 'number', description: 'Max events to return (default 20)' },
      },
    },
  },
];

// ── Tool executor ──────────────────────────────────────────────────────────────
async function executeTool(name, input) {
  console.log(`[chat:tool] ${name}`, JSON.stringify(input));
  try {
    switch (name) {
      case 'search_people':     return await airtable.searchPeople(input);
      case 'insert_person':     return await airtable.insertPerson(input);
      case 'update_person':     return await airtable.updatePerson(input);
      case 'delete_person':     return await airtable.deletePerson(input);
      case 'get_talks':         return await airtable.getTalks(input);
      case 'get_invitations':   return await airtable.getInvitations(input);
      case 'create_invitation': return await airtable.createInvitation(input);
      case 'update_record':     return await airtable.updateRecord(input);
      case 'delete_record':     return await airtable.deleteRecord(input);
      case 'get_wp_posts':      return await wp.getWpPosts(input);
      case 'count_wp_posts':    return await wp.countWpPosts(input);
      case 'get_youtube_videos':  return await youtube.getYoutubeVideos(input);
      case 'get_calendar_events': return await calendar.getCalendarEvents(input);
      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (err) {
    console.error(`[chat:tool:error] ${name}:`, err.message);
    return { error: err.message };
  }
}

// ── Main chat function (agentic tool loop) ─────────────────────────────────────
/**
 * @param {Array} messages  — Anthropic-format messages array (full history)
 * @returns {{ reply: string, updatedMessages: Array }}
 */
async function chat(messages) {
  let current = [...messages];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await client.messages.create({
      model:      MODEL,
      max_tokens: 4096,
      system:     SYSTEM_PROMPT,
      tools:      TOOLS,
      messages:   current,
    });

    // ── Claude finished — return text reply ──────────────────────────────────
    if (response.stop_reason === 'end_turn') {
      const textBlock = response.content.find(b => b.type === 'text');
      const reply     = textBlock?.text || '(no response)';
      current.push({ role: 'assistant', content: response.content });
      return { reply, updatedMessages: current };
    }

    // ── Claude wants to call tools ───────────────────────────────────────────
    if (response.stop_reason === 'tool_use') {
      const toolUseBlocks = response.content.filter(b => b.type === 'tool_use');

      // Add Claude's response (including tool_use blocks) to history
      current.push({ role: 'assistant', content: response.content });

      // Execute all requested tools (in parallel)
      const toolResults = await Promise.all(
        toolUseBlocks.map(async tb => {
          const result = await executeTool(tb.name, tb.input);
          return {
            type:        'tool_result',
            tool_use_id: tb.id,
            content:     JSON.stringify(result, null, 0),
          };
        })
      );

      // Feed results back to Claude
      current.push({ role: 'user', content: toolResults });
      continue;
    }

    // Unexpected stop reason — return whatever text we have
    const textBlock = response.content.find(b => b.type === 'text');
    return {
      reply: textBlock?.text || 'An unexpected response was received.',
      updatedMessages: current,
    };
  }

  return {
    reply:           'I reached the maximum number of steps. Please try rephrasing your request.',
    updatedMessages: current,
  };
}

module.exports = { chat };
