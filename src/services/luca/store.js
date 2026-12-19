// Persistent storage for the LUCA FX layer. All keys are stored in the shared
// PostgreSQL (or memory fallback) key-value database, so data survives restarts.

import { getFromDb, setInDb, deleteFromDb } from '../../utils/database.js';
import { logger } from '../../utils/logger.js';
import { buildDefaultLucaConfig, buildDefaultFeatures, FEATURE_DEFINITIONS, LUCA_BRAND } from '../../config/luca.js';

export const lucaKey = {
  config: (guildId) => `guild:${guildId}:luca:config`,
  history: (guildId) => `guild:${guildId}:luca:history`,
  jobs: (guildId) => `guild:${guildId}:luca:jobs`,
  events: (guildId) => `guild:${guildId}:luca:events`,
  violations: (guildId, userId) => `guild:${guildId}:luca:violations:${userId}`,
  violationPrefix: (guildId) => `guild:${guildId}:luca:violations:`,
  appeals: (guildId) => `guild:${guildId}:luca:appeals`,
  joins: (guildId) => `guild:${guildId}:luca:joins`,
  pending: (guildId) => `guild:${guildId}:luca:pending`,
  schedulerLease: 'luca:scheduler:lease',
  aiUsage: (guildId, day) => `guild:${guildId}:luca:aiusage:${day}`,
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, patch) {
  if (!isPlainObject(patch)) return patch;
  const result = { ...(isPlainObject(base) ? base : {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) => (isPlainObject(item) ? { ...item } : item));
    } else if (isPlainObject(value)) {
      result[key] = deepMerge({}, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function withDefaults(stored) {
  const defaults = buildDefaultLucaConfig();
  if (!isPlainObject(stored)) return defaults;
  const merged = deepMerge(defaults, stored);

  // Feature map must contain every known feature with its own defaults.
  merged.features = { ...buildDefaultFeatures(), ...(isPlainObject(stored.features) ? {} : {}) };
  const storedFeatures = isPlainObject(stored.features) ? stored.features : {};
  for (const key of Object.keys(FEATURE_DEFINITIONS)) {
    merged.features[key] = deepMerge(defaults.features[key], storedFeatures[key] || {});
  }
  delete merged.features.__proto__;

  if (!merged.timezone) merged.timezone = LUCA_BRAND.defaultTimezone;
  merged.moderation = deepMerge(defaults.moderation, stored.moderation || {});
  merged.ai = deepMerge(defaults.ai, stored.ai || {});
  merged.welcome = deepMerge(defaults.welcome, stored.welcome || {});
  merged.scheduler = deepMerge(defaults.scheduler, stored.scheduler || {});
  return merged;
}

export async function getLucaConfig(client, guildId) {
  try {
    const stored = await getFromDb(lucaKey.config(guildId), null);
    return withDefaults(stored);
  } catch (error) {
    logger.error(`[LUCA] Failed to read config for guild ${guildId}: ${error.message}`);
    return buildDefaultLucaConfig();
  }
}

export async function saveLucaConfig(client, guildId, config) {
  const normalized = withDefaults(config);
  normalized.updatedAt = new Date().toISOString();
  const ok = await setInDb(lucaKey.config(guildId), normalized);
  if (!ok) {
    logger.error(`[LUCA] Failed to save config for guild ${guildId}`);
  }
  return normalized;
}

export async function updateLucaConfig(client, guildId, patch) {
  const current = await getLucaConfig(client, guildId);
  const merged = deepMerge(current, patch);
  return saveLucaConfig(client, guildId, merged);
}

export async function resetLucaConfig(client, guildId) {
  await deleteFromDb(lucaKey.config(guildId));
  return buildDefaultLucaConfig();
}

export async function getHistory(client, guildId) {
  const history = await getFromDb(lucaKey.history(guildId), []);
  return Array.isArray(history) ? history : [];
}

export async function appendHistory(client, guildId, entry, limit = 250) {
  const history = await getHistory(client, guildId);
  history.push({ ...entry, at: entry.at || Date.now() });
  while (history.length > limit) history.shift();
  await setInDb(lucaKey.history(guildId), history);
  return history;
}

export async function hasHistory(client, guildId, feature, dedupeKey) {
  const history = await getHistory(client, guildId);
  return history.some((item) => item.feature === feature && item.dedupeKey === dedupeKey);
}

export async function getJobState(client, guildId) {
  const state = await getFromDb(lucaKey.jobs(guildId), {});
  return isPlainObject(state) ? state : {};
}

export async function saveJobState(client, guildId, state) {
  await setInDb(lucaKey.jobs(guildId), state);
}

export async function getEvents(client, guildId) {
  const events = await getFromDb(lucaKey.events(guildId), []);
  return Array.isArray(events) ? events : [];
}

export async function saveEvents(client, guildId, events) {
  await setInDb(lucaKey.events(guildId), events);
  return events;
}

export async function getViolations(client, guildId, userId) {
  const list = await getFromDb(lucaKey.violations(guildId, userId), []);
  return Array.isArray(list) ? list : [];
}

export async function saveViolations(client, guildId, userId, list) {
  await setInDb(lucaKey.violations(guildId, userId), list.slice(-100));
  return list;
}

export async function getAppeals(client, guildId) {
  const list = await getFromDb(lucaKey.appeals(guildId), []);
  return Array.isArray(list) ? list : [];
}

export async function saveAppeals(client, guildId, list) {
  await setInDb(lucaKey.appeals(guildId), list.slice(-200));
  return list;
}

export async function getJoinLog(client, guildId) {
  const list = await getFromDb(lucaKey.joins(guildId), []);
  return Array.isArray(list) ? list : [];
}

export async function appendJoinLog(client, guildId, entry, limit = 2000) {
  const list = await getJoinLog(client, guildId);
  list.push(entry);
  while (list.length > limit) list.shift();
  await setInDb(lucaKey.joins(guildId), list);
}

export async function getPending(client, guildId) {
  const list = await getFromDb(lucaKey.pending(guildId), []);
  return Array.isArray(list) ? list : [];
}

export async function savePending(client, guildId, list) {
  await setInDb(lucaKey.pending(guildId), list.slice(-100));
  return list;
}

export { deepMerge };
