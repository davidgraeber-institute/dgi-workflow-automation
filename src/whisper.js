'use strict';
const fs     = require('fs');
const path   = require('path');
const OpenAI = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

/**
 * Transcribe an audio file using OpenAI Whisper API.
 * Supported formats: mp3, mp4, mpeg, mpga, m4a, wav, webm
 * Max file size: 25 MB
 *
 * @param {string} filePath  - Absolute path to audio file on disk
 * @param {string} language  - ISO-639-1 language code (e.g. 'en', 'ru'). Optional.
 * @returns {Promise<string>} - Transcript text
 */
async function transcribeFile(filePath, language = 'en') {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Audio file not found: ${filePath}`);
  }

  const stats = fs.statSync(filePath);
  if (stats.size > 25 * 1024 * 1024) {
    throw new Error(`File too large: ${(stats.size / 1024 / 1024).toFixed(1)} MB (max 25 MB)`);
  }

  console.log(`[whisper] transcribing ${path.basename(filePath)} (${(stats.size / 1024).toFixed(0)} KB)`);

  const transcription = await openai.audio.transcriptions.create({
    file:     fs.createReadStream(filePath),
    model:    'whisper-1',
    language: language || undefined,
    response_format: 'text',
  });

  // openai returns a plain string when response_format = 'text'
  return typeof transcription === 'string' ? transcription.trim() : transcription.text?.trim() || '';
}

/**
 * Transcribe audio from a URL by downloading it first.
 * Used when Plaud sends a URL instead of a file.
 */
async function transcribeUrl(audioUrl, language = 'en') {
  const axios    = require('axios');
  const os       = require('os');
  const tmpPath  = path.join(os.tmpdir(), `dgi_audio_${Date.now()}.m4a`);

  const response = await axios.get(audioUrl, { responseType: 'arraybuffer', timeout: 60000 });
  fs.writeFileSync(tmpPath, Buffer.from(response.data));

  try {
    return await transcribeFile(tmpPath, language);
  } finally {
    fs.unlink(tmpPath, () => {});
  }
}

module.exports = { transcribeFile, transcribeUrl };
