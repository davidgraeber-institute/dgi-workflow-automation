'use strict';
const axios = require('axios');

function wpAuth() {
  const token = Buffer.from(
    `${process.env.WP_USERNAME}:${process.env.WP_APP_PASSWORD}`
  ).toString('base64');
  return { Authorization: `Basic ${token}` };
}

function cleanHtml(html = '') {
  return html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").trim();
}

/**
 * Resolve an author name to their WordPress user ID.
 * Returns { id, name, slug } or null if not found.
 */
async function resolveAuthor(name) {
  try {
    const res = await axios.get(`${process.env.WP_API_URL}/users`, {
      headers: wpAuth(),
      params: { search: name, per_page: 5, context: 'edit' },
    });
    if (res.data.length === 0) return null;
    // Pick closest name match
    const lower = name.toLowerCase();
    const best  = res.data.find(u => u.name.toLowerCase().includes(lower) || u.slug.toLowerCase().includes(lower.replace(/\s+/g, '-'))) || res.data[0];
    return { id: best.id, name: best.name, slug: best.slug };
  } catch (err) {
    console.error('[wp:resolveAuthor]', err.message);
    return null;
  }
}

/**
 * Get WordPress posts with optional filters.
 */
async function getWpPosts({ author_name, search, category, status = 'publish', per_page = 10, page = 1 }) {
  const params = { per_page, page, _embed: 1 };
  if (status !== 'all') params.status = status;
  if (search) params.search = search;

  if (author_name) {
    const author = await resolveAuthor(author_name);
    if (!author) {
      return { posts: [], total: 0, message: `No WordPress user found matching "${author_name}". Check the name and try again.` };
    }
    params.author      = author.id;
    params._authorName = author.name; // internal reference
  }

  if (category) {
    try {
      const catRes = await axios.get(`${process.env.WP_API_URL}/categories`, {
        params: { search: category, per_page: 5 },
      });
      if (catRes.data.length > 0) params.categories = catRes.data[0].id;
    } catch (_) { /* ignore category filter if it fails */ }
  }

  const res = await axios.get(`${process.env.WP_API_URL}/posts`, {
    headers: wpAuth(),
    params,
  });

  const total = parseInt(res.headers['x-wp-total']     || '0', 10);
  const pages = parseInt(res.headers['x-wp-totalpages'] || '1', 10);

  const posts = res.data.map(p => ({
    id:          p.id,
    title:       cleanHtml(p.title?.rendered || ''),
    link:        p.link,
    status:      p.status,
    date:        p.date,
    author_name: p._embedded?.author?.[0]?.name || 'Unknown',
    excerpt:     cleanHtml(p.excerpt?.rendered || '').substring(0, 220),
    categories:  (p._embedded?.['wp:term']?.[0] || []).map(c => c.name),
  }));

  return { posts, total, page, per_page, total_pages: pages };
}

/**
 * Count WordPress posts by author (or all posts).
 */
async function countWpPosts({ author_name, status = 'publish' }) {
  const params = { per_page: 1, page: 1 };
  if (status !== 'all') params.status = status;

  let resolvedAuthor = null;
  if (author_name) {
    resolvedAuthor = await resolveAuthor(author_name);
    if (!resolvedAuthor) {
      return { count: 0, message: `No WordPress user found matching "${author_name}".` };
    }
    params.author = resolvedAuthor.id;
  }

  const res = await axios.get(`${process.env.WP_API_URL}/posts`, {
    headers: wpAuth(),
    params,
  });

  const count = parseInt(res.headers['x-wp-total'] || '0', 10);
  return { count, author_name: resolvedAuthor?.name || 'All authors', status };
}

module.exports = { getWpPosts, countWpPosts };
