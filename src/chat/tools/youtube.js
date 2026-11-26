'use strict';
const axios = require('axios');

/**
 * Search the DGI YouTube channel for videos.
 * Requires YOUTUBE_API_KEY and optionally YOUTUBE_CHANNEL_ID in .env
 */
async function getYoutubeVideos({ query, max_results = 10 }) {
  if (!process.env.YOUTUBE_API_KEY) {
    return {
      error: 'YouTube is not configured. Add YOUTUBE_API_KEY (and optionally YOUTUBE_CHANNEL_ID) to your .env file.',
    };
  }

  const params = {
    part:       'snippet',
    type:       'video',
    maxResults: Math.min(max_results, 50),
    key:        process.env.YOUTUBE_API_KEY,
    order:      'relevance',
  };

  if (process.env.YOUTUBE_CHANNEL_ID) params.channelId = process.env.YOUTUBE_CHANNEL_ID;
  if (query) params.q = query;

  try {
    const res = await axios.get('https://www.googleapis.com/youtube/v3/search', { params });

    const videos = res.data.items.map(item => ({
      videoId:     item.id.videoId,
      title:       item.snippet.title,
      channel:     item.snippet.channelTitle,
      description: (item.snippet.description || '').substring(0, 200),
      publishedAt: item.snippet.publishedAt,
      thumbnail:   item.snippet.thumbnails?.default?.url,
      url:         `https://www.youtube.com/watch?v=${item.id.videoId}`,
    }));

    return {
      total_results: res.data.pageInfo?.totalResults || videos.length,
      results:       videos,
    };
  } catch (err) {
    const detail = err.response?.data?.error?.message || err.message;
    console.error('[youtube]', detail);
    return { error: `YouTube search failed: ${detail}` };
  }
}

module.exports = { getYoutubeVideos };
