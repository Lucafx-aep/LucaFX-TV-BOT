// Google Gemini API client (official Generative Language REST API).
// The API key comes from GEMINI_API_KEY and is never logged or echoed.

import { logger } from '../../utils/logger.js';

const DEFAULT_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 25000);

export class GeminiError extends Error {
  constructor(message, code = 'GEMINI_ERROR', status = null) {
    super(message);
    this.name = 'GeminiError';
    this.code = code;
    this.status = status;
  }
}

export function getGeminiApiKey() {
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function isGeminiConfigured() {
  return getGeminiApiKey().length > 0;
}

export function getGeminiModelOrder(lucaConfig = null) {
  const preferred = lucaConfig?.ai?.model || process.env.GEMINI_MODEL || '';
  const envFallbacks = (process.env.GEMINI_FALLBACK_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean);
  return [...new Set([preferred, ...envFallbacks, ...DEFAULT_MODELS].filter(Boolean))];
}

function extractText(data) {
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  return parts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('').trim();
}

function stripCodeFences(text) {
  return String(text || '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

export function safeParseJson(text) {
  const cleaned = stripCodeFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function mapHttpError(status, bodyText) {
  const snippet = String(bodyText || '').slice(0, 300);
  if (status === 400 && /API key/i.test(snippet)) return new GeminiError('Gemini API key is not valid.', 'INVALID_KEY', status);
  if (status === 401 || status === 403) return new GeminiError('Gemini API rejected the request (auth/permission).', 'AUTH', status);
  if (status === 404) return new GeminiError('Gemini model not found.', 'MODEL_NOT_FOUND', status);
  if (status === 429) return new GeminiError('Gemini rate limit reached. Try again shortly.', 'RATE_LIMIT', status);
  if (status >= 500) return new GeminiError('Gemini service is temporarily unavailable.', 'UNAVAILABLE', status);
  return new GeminiError(`Gemini request failed (${status}).`, 'REQUEST_FAILED', status);
}

/**
 * Generate text (or JSON) with Gemini, trying fallback models when a model is unavailable.
 */
export async function geminiGenerate({
  lucaConfig = null,
  systemPrompt = '',
  prompt = '',
  history = [],
  json = false,
  temperature,
  maxOutputTokens,
} = {}) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new GeminiError('Gemini is not configured. Add GEMINI_API_KEY on the host.', 'NOT_CONFIGURED');

  if (!prompt && (!history || history.length === 0)) {
    throw new GeminiError('Empty Gemini prompt.', 'EMPTY_PROMPT');
  }

  const models = getGeminiModelOrder(lucaConfig);
  const effectiveTemperature = Number.isFinite(Number(temperature))
    ? Number(temperature)
    : Number(lucaConfig?.ai?.temperature ?? 0.7);
  const effectiveMaxTokens = Number(maxOutputTokens || lucaConfig?.ai?.maxOutputTokens || 700);

  const contents = [];
  for (const turn of history || []) {
    if (!turn?.text) continue;
    contents.push({
      role: turn.role === 'assistant' || turn.role === 'model' ? 'model' : 'user',
      parts: [{ text: String(turn.text).slice(0, 4000) }],
    });
  }
  contents.push({ role: 'user', parts: [{ text: String(prompt).slice(0, 12000) }] });

  const body = {
    contents,
    generationConfig: {
      temperature: Math.min(Math.max(effectiveTemperature, 0), 2),
      maxOutputTokens: Math.min(Math.max(effectiveMaxTokens, 32), 4096),
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
    ],
  };
  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: String(systemPrompt).slice(0, 10000) }] };
  }

  let lastError = null;
  for (const model of models) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
      let response;
      try {
        response = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const error = mapHttpError(response.status, text);
        // Try the next model only when the model itself is unavailable.
        if (error.code === 'MODEL_NOT_FOUND' || error.code === 'UNAVAILABLE') {
          lastError = error;
          logger.warn(`[LUCA AI] Gemini model ${model} unavailable (${error.code}); trying fallback model.`);
          continue;
        }
        throw error;
      }

      const data = await response.json();
      if (data?.promptFeedback?.blockReason) {
        throw new GeminiError('The request was blocked by Gemini safety filters.', 'BLOCKED');
      }
      const text = extractText(data);
      if (!text) throw new GeminiError('Gemini returned an empty response.', 'EMPTY_RESPONSE');

      return { text, model, raw: data };
    } catch (error) {
      if (error instanceof GeminiError) {
        if (error.code === 'MODEL_NOT_FOUND' || error.code === 'UNAVAILABLE') {
          lastError = error;
          continue;
        }
        throw error;
      }
      if (error?.name === 'AbortError') {
        lastError = new GeminiError('Gemini request timed out.', 'TIMEOUT');
        continue;
      }
      lastError = new GeminiError('Could not reach Gemini.', 'NETWORK');
    }
  }

  throw lastError || new GeminiError('Gemini request failed.', 'REQUEST_FAILED');
}

export async function geminiJson(options) {
  const result = await geminiGenerate({ ...options, json: true });
  const parsed = safeParseJson(result.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new GeminiError('Gemini returned an invalid JSON response.', 'INVALID_JSON');
  }
  return { ...result, data: parsed };
}

/**
 * Safe status for /status and /ai status. Never returns the key itself.
 */
export function getGeminiPublicStatus() {
  const configured = isGeminiConfigured();
  return {
    configured,
    model: process.env.GEMINI_MODEL || DEFAULT_MODELS[0],
    fallbacks: getGeminiModelOrder().slice(1),
  };
}
