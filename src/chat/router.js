'use strict';
const express        = require('express');
const { randomUUID } = require('crypto');
const { chat }       = require('./claude');
const db             = require('../db');

const router = express.Router();

// ── POST /api/chat/message ─────────────────────────────────────────────────────
// Body: { message: string, sessionId?: string }
// Returns: { reply: string, sessionId: string }
router.post('/message', async (req, res) => {
  const { message, sessionId } = req.body;

  if (!message || !message.trim()) {
    return res.status(400).json({ error: 'message is required' });
  }

  const id = sessionId || randomUUID();

  // Load existing session or start fresh
  const session  = db.getChatSession(id);
  const messages = session ? session.messages : [];

  // Append the new user message
  messages.push({ role: 'user', content: message.trim() });

  try {
    const { reply, updatedMessages } = await chat(messages);

    // Persist updated conversation
    db.saveChatSession(id, updatedMessages);

    return res.json({ reply, sessionId: id });
  } catch (err) {
    console.error('[chat/message]', err.message);
    return res.status(500).json({
      error:  'Failed to process your message.',
      detail: err.message,
    });
  }
});

// ── GET /api/chat/sessions/:id ─────────────────────────────────────────────────
// Returns the message history for a session (for reload on page refresh).
router.get('/sessions/:id', (req, res) => {
  const session = db.getChatSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  // Convert Anthropic internal message format → simple { role, content } for frontend
  const history = session.messages
    .filter(m => typeof m.content === 'string' || (Array.isArray(m.content) && m.content.some(b => b.type === 'text')))
    .map(m => {
      if (typeof m.content === 'string') return { role: m.role, content: m.content };
      const textBlock = m.content.find(b => b.type === 'text');
      return textBlock ? { role: m.role, content: textBlock.text } : null;
    })
    .filter(Boolean);

  res.json({ sessionId: req.params.id, history });
});

// ── DELETE /api/chat/sessions/:id ──────────────────────────────────────────────
router.delete('/sessions/:id', (req, res) => {
  db.deleteChatSession(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
