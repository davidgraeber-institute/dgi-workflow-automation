/* DGI Assistant — Chat Frontend */
'use strict';

// ── State ──────────────────────────────────────────────────────────────────────
const SESSION_KEY = 'dgi_chat_session_id';
let sessionId     = localStorage.getItem(SESSION_KEY) || null;
let isLoading     = false;

// ── DOM refs ───────────────────────────────────────────────────────────────────
const messagesEl = document.getElementById('messages');
const inputEl    = document.getElementById('input');
const sendBtn    = document.getElementById('send-btn');
const typingEl   = document.getElementById('typing');
const welcomeEl  = document.getElementById('welcome');

// ── Marked.js config ───────────────────────────────────────────────────────────
if (typeof marked !== 'undefined') {
  marked.setOptions({
    breaks:   true,
    gfm:      true,
    sanitize: false,
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function formatTime(date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderMarkdown(text) {
  if (typeof marked === 'undefined') return escapeHtml(text).replace(/\n/g, '<br>');
  return marked.parse(text);
}

function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function scrollToBottom(smooth = true) {
  messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
}

function hideWelcome() {
  if (welcomeEl && welcomeEl.parentNode) {
    welcomeEl.style.opacity = '0';
    welcomeEl.style.transition = 'opacity .2s';
    setTimeout(() => welcomeEl.remove(), 200);
  }
}

// ── Add a message bubble to the UI ────────────────────────────────────────────
function addMessage(role, content) {
  hideWelcome();

  const wrap = document.createElement('div');
  wrap.className = `message ${role}`;

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  if (role === 'assistant') {
    bubble.innerHTML = renderMarkdown(content);
  } else {
    bubble.textContent = content;
  }

  const ts = document.createElement('p');
  ts.className   = 'timestamp';
  ts.textContent = formatTime(new Date());

  wrap.appendChild(bubble);
  wrap.appendChild(ts);
  messagesEl.appendChild(wrap);
  scrollToBottom();
  return wrap;
}

// ── Loading state ──────────────────────────────────────────────────────────────
function setLoading(state) {
  isLoading        = state;
  sendBtn.disabled = state;
  typingEl.style.display = state ? 'flex' : 'none';
  if (state) scrollToBottom();
}

// ── Send a message ─────────────────────────────────────────────────────────────
async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || isLoading) return;

  inputEl.value = '';
  autoResize(inputEl);
  addMessage('user', text);
  setLoading(true);

  try {
    const res = await fetch('/api/chat/message', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ message: text, sessionId }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Server error ${res.status}`);
    }

    const data = await res.json();
    sessionId  = data.sessionId;
    localStorage.setItem(SESSION_KEY, sessionId);
    addMessage('assistant', data.reply);
  } catch (err) {
    addMessage('assistant', `⚠️ **Error:** ${err.message}\n\nPlease check the server logs and try again.`);
  } finally {
    setLoading(false);
    inputEl.focus();
  }
}

// ── Keyboard handler ───────────────────────────────────────────────────────────
function handleKey(e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
}

// ── Auto-resize textarea ───────────────────────────────────────────────────────
function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 160) + 'px';
}

// ── Suggestion button ──────────────────────────────────────────────────────────
function suggest(text) {
  inputEl.value = text;
  autoResize(inputEl);
  inputEl.focus();
  // Position cursor at end
  const len = inputEl.value.length;
  inputEl.setSelectionRange(len, len);
}

// ── Clear chat ─────────────────────────────────────────────────────────────────
async function clearChat() {
  if (!confirm('Clear the conversation? This cannot be undone.')) return;

  // Delete from server
  if (sessionId) {
    try {
      await fetch(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' });
    } catch (_) { /* ignore */ }
    localStorage.removeItem(SESSION_KEY);
    sessionId = null;
  }

  // Reload page to show welcome screen again
  location.reload();
}

// ── Restore previous session on load ──────────────────────────────────────────
async function restoreSession() {
  if (!sessionId) return;
  try {
    const res = await fetch(`/api/chat/sessions/${sessionId}`);
    if (!res.ok) {
      // Session not found — start fresh
      localStorage.removeItem(SESSION_KEY);
      sessionId = null;
      return;
    }
    const data = await res.json();
    if (data.history && data.history.length > 0) {
      hideWelcome();
      data.history.forEach(msg => {
        // Suppress tool_result messages from being shown
        if (typeof msg.content === 'string' && msg.content.trim()) {
          addMessage(msg.role, msg.content);
        }
      });
      scrollToBottom(false);
    }
  } catch (_) {
    // Network error — just start fresh UI without crashing
  }
}

// ── Init ───────────────────────────────────────────────────────────────────────
(async function init() {
  await restoreSession();
  inputEl.focus();
})();
