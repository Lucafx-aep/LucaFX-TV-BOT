// LUCA FX Gemini AI: member assistant + natural-language admin actions.
// The AI never executes arbitrary code and never bypasses Discord permissions.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, ChannelType } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getFromDb, setInDb, getLeaderboard } from '../../utils/database.js';
import { FEATURE_DEFINITIONS, getFeatureLabel } from '../../config/luca.js';
import { geminiGenerate, geminiJson, isGeminiConfigured, GeminiError } from './gemini.js';
import { buildMemberSystemPrompt } from './knowledge.js';
import { isAdminMember, isModeratorMember } from './permissions.js';
import {
  lucaKey, getLucaConfig, updateLucaConfig, getPending, savePending, appendHistory,
} from './store.js';
import {
  resolveChannel, resolveFeatureChannel, isTextChannel, listGuildTextChannels, normalizeName,
} from './channels.js';
import { parseHHMM, isValidTimeZone } from './scheduler.js';
import { parseEventTime, createEvent, updateEvent, buildEventEmbed, buildEventButtons, formatEventTime } from './events.js';
import { explainWarning } from './automod.js';
import { getGuildConfig } from '../config/guildConfig.js';

const userHits = new Map();

export const ADMIN_ACTION_NAMES = [
  'create_role', 'delete_role', 'set_feature_channel', 'set_feature_enabled', 'set_feature_time',
  'set_feature_frequency', 'post_announcement', 'create_poll', 'schedule_event',
  'get_joins', 'explain_warning', 'get_status', 'unknown',
];

export const READ_ONLY_ACTIONS = new Set(['get_joins', 'explain_warning', 'get_status', 'unknown']);

export function resetAiRateLimits() {
  userHits.clear();
}

function sanitizeAiText(text) {
  return String(text || '')
    .replace(/@(everyone|here)/gi, '@\u200b$1')
    .replace(/<@&\d+>/g, (m) => m)
    .trim();
}

export function splitMessage(text, max = 1900) {
  const str = String(text || '');
  const chunks = [];
  let rest = str;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

function checkUserRate(userId, maxPerMinute) {
  const now = Date.now();
  const hits = (userHits.get(userId) || []).filter((t) => now - t < 60000);
  if (hits.length >= maxPerMinute) {
    userHits.set(userId, hits);
    return false;
  }
  hits.push(now);
  userHits.set(userId, hits);
  return true;
}

async function checkGuildDaily(client, guildId, maxPerDay) {
  const day = new Date().toISOString().slice(0, 10);
  const key = lucaKey.aiUsage(guildId, day);
  const count = Number(await getFromDb(key, 0)) || 0;
  if (count >= maxPerDay) return false;
  await setInDb(key, count + 1, 172800);
  return true;
}

export async function checkAiLimits(client, guildId, userId, config) {
  const maxPerUser = Number(config.ai?.maxRequestsPerUserPerMinute || 6);
  const maxPerGuild = Number(config.ai?.maxRequestsPerGuildPerDay || 800);
  if (!checkUserRate(userId, maxPerUser)) return { allowed: false, reason: 'user_rate' };
  const guildOk = await checkGuildDaily(client, guildId, maxPerGuild);
  if (!guildOk) return { allowed: false, reason: 'guild_daily' };
  return { allowed: true };
}

/* ------------------------------------------------------------------ */
/* Member conversation                                                 */
/* ------------------------------------------------------------------ */

export async function answerMemberQuestion({ client, guild, member, question, config }) {
  if (!isGeminiConfigured()) {
    return { ok: false, code: 'NOT_CONFIGURED', text: 'The AI assistant is not configured on this bot yet. Ask a staff member for help.' };
  }
  const limits = await checkAiLimits(client, guild.id, member.id, config);
  if (!limits.allowed) {
    return { ok: false, code: limits.reason, text: limits.reason === 'guild_daily' ? 'The AI assistant reached its daily limit. Please try again tomorrow.' : 'You are asking too fast. Please wait a moment and try again.' };
  }

  try {
    const systemPrompt = buildMemberSystemPrompt(guild, config);
    const { text, model } = await geminiGenerate({
      lucaConfig: config,
      systemPrompt,
      prompt: `Member ${member.user?.username || member.displayName || 'Member'} asks: ${String(question).slice(0, 2000)}`,
      temperature: Number(config.ai?.temperature ?? 0.7),
      maxOutputTokens: Number(config.ai?.maxOutputTokens ?? 700),
    });
    return { ok: true, text: sanitizeAiText(text), model };
  } catch (error) {
    const code = error instanceof GeminiError ? error.code : 'UNKNOWN';
    logger.warn(`[LUCA AI] Member answer failed (${code}): ${error.message}`);
    const message = code === 'RATE_LIMIT'
      ? 'The AI is busy right now (rate limit). Please try again in a minute.'
      : code === 'BLOCKED'
        ? 'I cannot help with that request.'
        : code === 'INVALID_KEY' || code === 'AUTH'
          ? 'The AI key is not valid. Please tell an administrator.'
          : 'The AI assistant is unavailable right now. Please try again later or ask staff.';
    return { ok: false, code, text: message };
  }
}

export async function maybeHandleAiConversation(message, client) {
  try {
    if (!message.guild || message.author?.bot || !message.member) return false;
    const content = message.content || '';
    if (!content.trim()) return false;

    const config = await getLucaConfig(client, message.guild.id);
    if (!config.ai?.enabled || !config.ai?.memberChatEnabled) return false;

    const guildConfig = await getGuildConfig(client, message.guild.id);
    const prefix = guildConfig?.prefix || '!';
    if (prefix && content.startsWith(prefix)) return false;

    const mentioned = message.mentions?.users?.has?.(client.user.id);
    const repliedToBot = message.mentions?.repliedUser?.id === client.user.id || (message.reference?.messageId && message.channel?.messages ? false : false);
    const inAiChannel = config.ai.chatChannelId && message.channel.id === config.ai.chatChannelId;
    if (!mentioned && !repliedToBot && !inAiChannel) return false;

    const question = content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();
    if (!question) {
      await message.reply({ content: 'Ask me anything about LUCA FX: channels, rules, events, movies or the LUCA FX apps.', allowedMentions: { parse: [] } }).catch(() => {});
      return true;
    }

    if (!isGeminiConfigured()) {
      if (mentioned) {
        await message.reply({ content: 'The AI assistant is not configured yet. An admin can add GEMINI_API_KEY on the host.', allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
        return true;
      }
      return false;
    }

    if (inAiChannel && message.channel?.sendTyping) await message.channel.sendTyping().catch(() => {});

    const result = await answerMemberQuestion({ client, guild: message.guild, member: message.member, question, config });
    if (!result.ok && !mentioned && result.code === 'NOT_CONFIGURED') return false;

    const chunks = splitMessage(result.text, 1900);
    for (let i = 0; i < chunks.length; i += 1) {
      await message.channel.send({ content: chunks[i], allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    }
    return true;
  } catch (error) {
    logger.error(`[LUCA AI] Conversation handling failed: ${error.message}`);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Admin natural-language actions                                      */
/* ------------------------------------------------------------------ */

export function featureKeyFromText(text) {
  const lower = String(text || '').toLowerCase();
  const aliases = [
    ['movie_recommendation', ['movie recommendation', 'movie recommendations', 'daily movie']],
    ['trailer_drop', ['trailer', 'trailers']],
    ['movie_discussion', ['movie discussion', 'discussion topic']],
    ['poll_of_the_week', ['poll of the week', 'weekly poll']],
    ['community_highlight', ['community highlight', 'highlights']],
    ['event_announcement', ['event announcement', 'event announcements']],
    ['streaming_schedule', ['streaming schedule', 'stream schedule']],
    ['conversation_starter', ['conversation starter', 'general chat prompt']],
    ['introduction_prompt', ['introduction prompt', 'intro prompt']],
    ['creative_prompt', ['creative prompt', 'creative corner']],
    ['gaming_prompt', ['gaming prompt', 'game zone']],
    ['tech_tip', ['tech tip', 'tech talk']],
    ['tutorial_share', ['tutorial']],
    ['rules_reminder', ['rules reminder', 'rules reminder']],
  ];
  for (const [key, words] of aliases) {
    if (words.some((w) => lower.includes(w))) return key;
  }
  for (const key of Object.keys(FEATURE_DEFINITIONS)) {
    if (lower.includes(key.replace(/_/g, ' '))) return key;
  }
  return null;
}

function findMember(guild, input) {
  if (!input) return null;
  const raw = String(input).trim();
  const idMatch = /(\d{15,25})/.exec(raw);
  if (idMatch) return guild.members.cache.get(idMatch[1]) || null;
  const norm = normalizeName(raw);
  if (!norm) return null;
  return guild.members.cache.find((member) => {
    const username = normalizeName(member.user.username);
    const display = normalizeName(member.displayName);
    return username === norm || display === norm || username.includes(norm) || display.includes(norm);
  }) || null;
}

export function validateAdminAction(raw) {
  if (!raw || typeof raw !== 'object') return { action: 'unknown', params: {}, invalid: 'Empty action' };
  const action = ADMIN_ACTION_NAMES.includes(raw.action) ? raw.action : 'unknown';
  const p = raw.params && typeof raw.params === 'object' ? raw.params : raw;
  const params = {};

  const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const feature = str(p.feature).toLowerCase();

  switch (action) {
    case 'create_role': {
      params.name = str(p.name || p.roleName || p.role, 80);
      if (params.name.length < 2) return { action: 'unknown', params: {}, invalid: 'Role name is too short.' };
      if (/^@?everyone$/i.test(params.name)) return { action: 'unknown', params: {}, invalid: 'Cannot create a role named everyone.' };
      const color = str(p.color, 16);
      if (/^#?[0-9a-fA-F]{6}$/.test(color)) params.color = color.startsWith('#') ? color : `#${color}`;
      return { action, params };
    }
    case 'delete_role': {
      params.role = str(p.role || p.roleName || p.name, 80);
      if (!params.role) return { action: 'unknown', params: {}, invalid: 'Role name is required.' };
      return { action, params };
    }
    case 'set_feature_channel': {
      if (!FEATURE_DEFINITIONS[feature]) return { action: 'unknown', params: {}, invalid: `Unknown feature "${feature}".` };
      params.feature = feature;
      params.channel = str(p.channel || p.channelName || p.channelId || p.name, 120);
      if (!params.channel) return { action: 'unknown', params: {}, invalid: 'Channel is required.' };
      return { action, params };
    }
    case 'set_feature_enabled': {
      if (!FEATURE_DEFINITIONS[feature]) return { action: 'unknown', params: {}, invalid: `Unknown feature "${feature}".` };
      params.feature = feature;
      params.enabled = p.enabled === true || p.enabled === 'true';
      return { action, params };
    }
    case 'set_feature_time': {
      if (!FEATURE_DEFINITIONS[feature]) return { action: 'unknown', params: {}, invalid: `Unknown feature "${feature}".` };
      const time = str(p.time, 10);
      if (!parseHHMM(time)) return { action: 'unknown', params: {}, invalid: 'Time must be HH:MM (24h).' };
      params.feature = feature;
      params.time = time.length === 4 ? `0${time}` : time;
      const tz = str(p.timezone, 60);
      if (tz && isValidTimeZone(tz)) params.timezone = tz;
      return { action, params };
    }
    case 'set_feature_frequency': {
      if (!FEATURE_DEFINITIONS[feature]) return { action: 'unknown', params: {}, invalid: `Unknown feature "${feature}".` };
      const frequency = str(p.frequency).toLowerCase();
      if (!['daily', 'weekly', 'interval'].includes(frequency)) return { action: 'unknown', params: {}, invalid: 'Frequency must be daily, weekly or interval.' };
      params.feature = feature;
      params.frequency = frequency;
      if (frequency === 'interval') params.intervalDays = Math.min(Math.max(Number(p.intervalDays) || 1, 1), 30);
      if (frequency === 'weekly') {
        const days = Array.isArray(p.daysOfWeek) ? p.daysOfWeek.map(Number).filter((d) => d >= 0 && d <= 6) : [];
        params.daysOfWeek = days.length > 0 ? days : [1];
      }
      return { action, params };
    }
    case 'post_announcement': {
      params.title = str(p.title, 200) || 'LUCA FX Announcement';
      params.message = str(p.message || p.description || p.text, 3000);
      params.channel = str(p.channel || p.channelName, 120);
      if (params.message.length < 4) return { action: 'unknown', params: {}, invalid: 'Announcement text is missing.' };
      return { action, params };
    }
    case 'create_poll': {
      params.question = str(p.question, 280);
      params.channel = str(p.channel || p.channelName, 120);
      const options = Array.isArray(p.options) ? p.options.map((o) => str(o, 55)).filter(Boolean) : [];
      params.options = options.slice(0, 10);
      if (params.question.length < 4) return { action: 'unknown', params: {}, invalid: 'Poll question is missing.' };
      if (params.options.length < 2) return { action: 'unknown', params: {}, invalid: 'A poll needs at least two options.' };
      return { action, params };
    }
    case 'schedule_event': {
      params.title = str(p.title, 120);
      params.description = str(p.description, 900);
      params.startAt = str(p.startAt || p.time || p.date, 60);
      params.type = ['event', 'watch_party', 'stream', 'contest', 'tournament'].includes(p.type) ? p.type : 'event';
      params.channel = str(p.channel || p.channelName, 120);
      if (params.title.length < 3) return { action: 'unknown', params: {}, invalid: 'Event title is missing.' };
      if (!parseEventTime(params.startAt)) return { action: 'unknown', params: {}, invalid: 'Event time is missing or in the past. Use an ISO date/time such as 2026-12-25T18:00:00Z or 2026-12-25 18:00 (UTC).' };
      return { action, params };
    }
    case 'get_joins': {
      params.days = Math.min(Math.max(Number(p.days) || 7, 1), 90);
      return { action, params };
    }
    case 'explain_warning': {
      params.user = str(p.user || p.userId || p.member, 120);
      if (!params.user) return { action: 'unknown', params: {}, invalid: 'Which member should I explain?' };
      return { action, params };
    }
    case 'get_status':
      return { action, params };
    default:
      return { action: 'unknown', params: {}, invalid: null };
  }
}

const ADMIN_SYSTEM_PROMPT = [
  'You convert a Discord server administrator request into ONE JSON action for the LUCA FX bot.',
  'Return JSON only, with shape: {"action": string, "params": object, "reply": string}.',
  'Allowed actions and params:',
  '- create_role {"name": string, "color?": "#RRGGBB"}',
  '- delete_role {"role": string}',
  '- set_feature_channel {"feature": key, "channel": channel name or id}',
  '- set_feature_enabled {"feature": key, "enabled": boolean}',
  '- set_feature_time {"feature": key, "time": "HH:MM", "timezone?": string}',
  '- set_feature_frequency {"feature": key, "frequency": "daily|weekly|interval", "intervalDays?": number, "daysOfWeek?": number[]}',
  '- post_announcement {"title": string, "message": string, "channel?": string}',
  '- create_poll {"question": string, "options": string[], "channel?": string}',
  '- schedule_event {"title": string, "description": string, "startAt": ISO string, "type": "event|watch_party|stream|contest|tournament", "channel?": string}',
  '- get_joins {"days": number}',
  '- explain_warning {"user": user id, mention or username}',
  '- get_status {}',
  '- unknown {} when the request is not one of these actions.',
  'Never invent movie facts. Never output code, shell commands or URLs to run. Never claim an action already happened. Keep reply short.',
].join('\n');

async function buildAdminContext(guild, config) {
  const channels = listGuildTextChannels(guild).slice(0, 120).map((c) => `#${c.name}`).join(', ');
  const roles = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id).slice(0, 60).map((r) => r.name).join(', ');
  const features = Object.entries(FEATURE_DEFINITIONS).map(([key, def]) => `${key} (${def.label}) -> ${config.features?.[key]?.channelKey || def.channelKey}, enabled=${Boolean(config.features?.[key]?.enabled)}`).join('\n');
  return `Server: ${guild.name}\nServer timezone: ${config.timezone}\nText channels: ${channels}\nRoles: ${roles}\nFeatures:\n${features}`;
}

export function ruleBasedAdminIntent(text, guild = null, config = null) {
  const raw = String(text || '').trim();
  const lower = raw.toLowerCase();

  if (/\b(status|overview|health)\b/.test(lower) && !/post|create/.test(lower)) {
    return validateAdminAction({ action: 'get_status', params: {} });
  }

  const joins = /(?:how many|number of|count).*(?:joined|joins|new members|members joined)/.exec(lower);
  if (joins) {
    const days = /today|24 hours/.test(lower) ? 1 : /month|30 days/.test(lower) ? 30 : 7;
    return validateAdminAction({ action: 'get_joins', params: { days } });
  }

  if (/(why|explain).*(warn|warning|timeout|punish|mute|strike|case)/.test(lower)) {
    const mention = /<@!?(\d+)>/.exec(raw);
    const id = /\b(\d{15,25})\b/.exec(raw);
    const user = mention?.[1] || id?.[1] || raw.replace(/.*?(?:member|user|to)\s+/i, '').replace(/[?.!]/g, '').trim();
    return validateAdminAction({ action: 'explain_warning', params: { user } });
  }

  const roleCreate = /\bcreate\s+(?:a\s+|the\s+|new\s+)*([\w\s-]{2,40}?)\s+role\b/i.exec(raw);
  if (roleCreate) {
    return validateAdminAction({ action: 'create_role', params: { name: roleCreate[1].trim() } });
  }

  const roleDelete = /\bdelete\s+(?:the\s+)?([\w\s-]{2,40}?)\s+role\b/i.exec(raw);
  if (roleDelete) {
    return validateAdminAction({ action: 'delete_role', params: { role: roleDelete[1].trim() } });
  }

  const channelChange = /\b(?:change|set|move|update)\b.*?(?:channel|destination)\s+(?:for\s+)?(.+?)\s+(?:to|into)\s+(.+)$/i.exec(raw)
    || /\b(?:change|set|move)\s+(.+?)\s+(?:channel|destination)\s+to\s+(.+)$/i.exec(raw);
  if (channelChange) {
    const feature = featureKeyFromText(channelChange[1]);
    if (feature) {
      const channel = channelChange[2].replace(/[<#>]/g, '').trim();
      return validateAdminAction({ action: 'set_feature_channel', params: { feature, channel } });
    }
  }

  const timeChange = /\b(?:change|set|post|schedule)\b.*?(.+?)\s+(?:at|to)\s+(\d{1,2}:\d{2})\b/i.exec(raw);
  if (timeChange) {
    const feature = featureKeyFromText(timeChange[1]);
    if (feature && /\b(time|at|schedule|post)\b/i.test(lower)) {
      return validateAdminAction({ action: 'set_feature_time', params: { feature, time: timeChange[2] } });
    }
  }

  const disable = /\b(disable|turn off|stop|pause)\b/i.exec(raw);
  if (disable) {
    const feature = featureKeyFromText(raw.slice(disable.index + disable[0].length));
    if (feature) return validateAdminAction({ action: 'set_feature_enabled', params: { feature, enabled: false } });
  }

  const enable = /\b(enable|turn on|start|resume)\b/i.exec(raw);
  if (enable) {
    const feature = featureKeyFromText(raw.slice(enable.index + enable[0].length));
    if (feature) return validateAdminAction({ action: 'set_feature_enabled', params: { feature, enabled: true } });
  }

  const announcement = /\b(?:post|send|publish)\s+(?:an?\s+)?announcement(?:\s+(?:about|that says|saying|:|-))?\s*(.+)$/i.exec(raw);
  if (announcement) {
    const body = announcement[1].trim();
    const channelMatch = /#([\w-]+)/.exec(body);
    return validateAdminAction({ action: 'post_announcement', params: { title: 'Announcement', message: body.replace(/#[\w-]+/g, '').trim(), channel: channelMatch?.[1] || '' } });
  }

  const poll = /\b(?:create|make|post|start)\s+(?:a\s+)?poll\s*(?:for|about|on)?\s*[:\-]?\s*(.+)$/i.exec(raw);
  if (poll) {
    const body = poll[1].trim();
    const [question, rest] = body.includes('?') ? [body.slice(0, body.indexOf('?') + 1).trim(), body.slice(body.indexOf('?') + 1).trim()] : [body, ''];
    const options = rest.split(/\s*(?:\/|,|\||;)\s*/).map((o) => o.trim()).filter(Boolean);
    if (options.length >= 2) return validateAdminAction({ action: 'create_poll', params: { question, options } });
    return validateAdminAction({ action: 'create_poll', params: { question: body, options: [] } });
  }

  const event = /\b(?:schedule|create|plan)\s+(?:an?\s+)?(watch party|event|stream|contest|tournament)\s*(?:for|on|at|:)?\s*(.*)$/i.exec(raw);
  if (event) {
    const typeMap = { 'watch party': 'watch_party', event: 'event', stream: 'stream', contest: 'contest', tournament: 'tournament' };
    const rest = event[2].trim();
    const iso = /(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?)/.exec(rest)?.[1] || '';
    return validateAdminAction({
      action: 'schedule_event',
      params: { title: rest.replace(iso, '').replace(/^[-:\s]+/, '').trim() || `${event[1]}`, startAt: iso, type: typeMap[event[1].toLowerCase()] || 'event' },
    });
  }

  return validateAdminAction({ action: 'unknown', params: {} });
}

export function describeAdminAction(action) {
  const p = action.params || {};
  switch (action.action) {
    case 'create_role': return `Create role **${p.name || p.roleName || p.role}** (no Administrator permission, below the bot role).`;
    case 'delete_role': return `Delete role **${p.role || p.roleName}**.`;
    case 'set_feature_channel': return `Set **${getFeatureLabel(p.feature)}** destination to the resolved channel **${p.channel}** (preview below).`;
    case 'set_feature_enabled': return `${p.enabled ? 'Enable' : 'Disable'} **${getFeatureLabel(p.feature)}**.`;
    case 'set_feature_time': return `Set **${getFeatureLabel(p.feature)}** time to **${p.time}**${p.timezone ? ` (${p.timezone})` : ''}.`;
    case 'set_feature_frequency': return `Set **${getFeatureLabel(p.feature)}** frequency to **${p.frequency}**${p.intervalDays ? ` every ${p.intervalDays} day(s)` : ''}${p.daysOfWeek ? ` on days ${p.daysOfWeek.join(',')}` : ''}.`;
    case 'post_announcement': return `Post announcement **${p.title}** to channel **${p.channel || 'announcements (default)'}**.`;
    case 'create_poll': return `Create poll **${p.question}** with options: ${(p.options || []).join(' / ')}.`;
    case 'schedule_event': return `Schedule ${p.type} **${p.title}** at **${p.startAt}**${p.channel ? ` and announce in **${p.channel}**` : ''}.`;
    default: return 'Unknown action.';
  }
}

function findRole(guild, input) {
  const raw = String(input || '').trim();
  const id = raw.replace(/[<@&>]/g, '');
  if (/^\d{15,25}$/.test(id)) return guild.roles.cache.get(id) || null;
  const norm = normalizeName(raw);
  return guild.roles.cache.find((role) => normalizeName(role.name) === norm)
    || guild.roles.cache.find((role) => normalizeName(role.name).includes(norm) && norm.length >= 3)
    || null;
}

export function computeJoinStats(guild, days = 7) {
  const cutoff = Date.now() - days * 86400000;
  const members = [...guild.members.cache.values()];
  let humans = 0;
  let bots = 0;
  for (const member of members) {
    const joined = member.joinedTimestamp || 0;
    if (joined >= cutoff) {
      if (member.user.bot) bots += 1;
      else humans += 1;
    }
  }
  return { humans, bots, total: humans + bots, cached: members.length, memberCount: guild.memberCount, days };
}

async function resolveAnnouncementChannel(guild, config, requested, fallbackFeature) {
  if (requested) {
    const channel = resolveChannel(guild, requested);
    if (channel && isTextChannel(channel)) return channel;
    return null;
  }
  return resolveChannel(guild, config.channels?.announcements || 'announcements')
    || resolveFeatureChannel(guild, config, fallbackFeature)
    || guild.publicUpdatesChannel
    || null;
}

/**
 * Execute a validated admin action. Caller must have checked isAdminMember.
 */
export async function executeAdminAction({ client, guild, member, action, config }) {
  const p = action.params || {};
  const reason = `LUCA FX admin action by ${member.user?.tag || member.id}`;

  switch (action.action) {
    case 'create_role': {
      if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return { ok: false, text: 'I need the Manage Roles permission to create roles.' };
      }
      const existing = guild.roles.cache.find((role) => role.name.toLowerCase() === p.name.toLowerCase());
      if (existing) {
        return { ok: true, text: `Role <@&${existing.id}> already exists. No duplicate was created.` };
      }
      const created = await guild.roles.create({ name: p.name.slice(0, 100), color: p.color || null, hoist: false, mentionable: false, permissions: [], reason });
      const lower = p.name.toLowerCase();
      const key = lower.includes('vip') ? 'vip' : lower.includes('moderator') ? 'moderator' : lower.includes('staff') ? 'staff' : lower === 'verified' ? 'verified' : null;
      if (key) {
        await updateLucaConfig(client, guild.id, { roles: { [key]: created.id } });
      }
      return { ok: true, text: `Created role <@&${created.id}> (${created.name}) with no special permissions.` };
    }
    case 'delete_role': {
      if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return { ok: false, text: 'I need the Manage Roles permission to delete roles.' };
      }
      const role = findRole(guild, p.role);
      if (!role) return { ok: false, text: `Role **${p.role}** was not found.` };
      if (role.id === guild.id || role.managed) return { ok: false, text: 'I cannot delete @everyone or a managed/integration role.' };
      if (role.position >= guild.members.me.roles.highest.position) return { ok: false, text: 'That role is above my highest role, so I cannot delete it.' };
      const name = role.name;
      await role.delete(reason);
      const entries = Object.entries(config.roles || {}).filter(([, id]) => id === role.id);
      if (entries.length > 0) {
        const patch = {};
        for (const [key] of entries) patch[key] = null;
        await updateLucaConfig(client, guild.id, { roles: patch });
      }
      return { ok: true, text: `Deleted role **${name}**.` };
    }
    case 'set_feature_channel': {
      const channel = resolveChannel(guild, p.channel);
      if (!channel || !isTextChannel(channel)) return { ok: false, text: `I could not find a text channel named **${p.channel}**.` };
      await updateLucaConfig(client, guild.id, { features: { [p.feature]: { channelId: channel.id } } });
      return { ok: true, text: `**${getFeatureLabel(p.feature)}** will now post in <#${channel.id}>.` };
    }
    case 'set_feature_enabled': {
      await updateLucaConfig(client, guild.id, { features: { [p.feature]: { enabled: Boolean(p.enabled) } } });
      return { ok: true, text: `**${getFeatureLabel(p.feature)}** is now **${p.enabled ? 'enabled' : 'disabled'}**.` };
    }
    case 'set_feature_time': {
      const patch = { time: p.time };
      if (p.timezone) patch.timezone = p.timezone;
      await updateLucaConfig(client, guild.id, { features: { [p.feature]: patch } });
      return { ok: true, text: `**${getFeatureLabel(p.feature)}** now runs at **${p.time}**${p.timezone ? ` (${p.timezone})` : ''}.` };
    }
    case 'set_feature_frequency': {
      const patch = { frequency: p.frequency };
      if (p.intervalDays) patch.intervalDays = p.intervalDays;
      if (p.daysOfWeek) patch.daysOfWeek = p.daysOfWeek;
      await updateLucaConfig(client, guild.id, { features: { [p.feature]: patch } });
      return { ok: true, text: `**${getFeatureLabel(p.feature)}** frequency set to **${p.frequency}**.` };
    }
    case 'post_announcement': {
      const channel = await resolveAnnouncementChannel(guild, config, p.channel, 'event_announcement');
      if (!channel) return { ok: false, text: 'I could not find the announcement channel. Map it in /config or mention a channel.' };
      const embed = createEmbed({ title: p.title, description: p.message, color: 'primary', fields: [{ name: 'Posted by', value: `${member.user?.tag || `<@${member.id}>`} (admin)` }] });
      const message = await channel.send({ content: '@everyone', embeds: [embed], allowedMentions: { parse: ['everyone'] } });
      await appendHistory(client, guild.id, { feature: 'announcement', dedupeKey: `announce:${message.id}`, channelId: channel.id, messageId: message.id, posted: true, by: member.id });
      return { ok: true, text: `Announcement posted in <#${channel.id}>.` };
    }
    case 'create_poll': {
      const channel = await resolveAnnouncementChannel(guild, config, p.channel, 'poll_of_the_week');
      if (!channel) return { ok: false, text: 'I could not find the poll channel. Map it in /config or mention a channel.' };
      const embed = createEmbed({ title: 'Community Poll', description: `${p.question}\n\nVote below.`, color: 'info' });
      const message = await channel.send({
        embeds: [embed],
        poll: {
          question: { text: p.question.slice(0, 300) },
          answers: p.options.slice(0, 10).map((text) => ({ text: text.slice(0, 55) })),
          duration: 48,
          allowMultiselect: false,
        },
      });
      await appendHistory(client, guild.id, { feature: 'poll', dedupeKey: `poll:${message.id}`, channelId: channel.id, messageId: message.id, posted: true, by: member.id });
      return { ok: true, text: `Poll posted in <#${channel.id}>.` };
    }
    case 'schedule_event': {
      const start = parseEventTime(p.startAt);
      if (!start) return { ok: false, text: 'That event time is not valid or is in the past.' };
      const channel = await resolveAnnouncementChannel(guild, config, p.channel, 'event_announcement');
      if (!channel) return { ok: false, text: 'I could not find the event announcement channel. Map it in /config or mention a channel.' };
      const event = await createEvent(client, guild.id, {
        title: p.title, description: p.description, type: p.type, startAt: start, channelId: channel.id, createdBy: member.id,
      });
      const message = await channel.send({ embeds: [buildEventEmbed(event, { timezone: config.timezone })], components: buildEventButtons(event) });
      await updateEvent(client, guild.id, event.id, { announced: true, announcementMessageId: message.id });
      await appendHistory(client, guild.id, { feature: 'event', dedupeKey: `event:${event.id}`, channelId: channel.id, messageId: message.id, posted: true, by: member.id });
      return { ok: true, text: `Event **${event.title}** scheduled for ${formatEventTime(event.startAt, config.timezone)} and announced in <#${channel.id}>.` };
    }
    case 'get_joins': {
      try {
        if (guild.members.cache.size < guild.memberCount * 0.9 && guild.members.fetch) {
          await guild.members.fetch().catch(() => {});
        }
      } catch { /* ignore */ }
      const stats = computeJoinStats(guild, p.days);
      const lines = [
        `**${stats.humans}** human member(s) joined in the last **${stats.days}** day(s).`,
        `Bots: ${stats.bots}. Total: ${stats.total}.`,
        `Server member count: ${stats.memberCount}.`,
      ];
      if (stats.cached < guild.memberCount * 0.8) lines.push('(Member list may be incomplete; reconnect the bot with the Server Members intent for exact numbers.)');
      return { ok: true, text: lines.join('\n') };
    }
    case 'explain_warning': {
      const target = findMember(guild, p.user);
      if (!target) return { ok: false, text: `I could not find a member matching **${p.user}** in the server cache. Use a mention or user ID.` };
      const { violations, cases } = await explainWarning(client, guild.id, target.id);
      const lines = [];
      lines.push(`**${target.user.tag}** (${target.id})`);
      if (violations.length === 0 && cases.length === 0) {
        lines.push('No AutoMod violations or moderation cases were found for this member.');
      } else {
        if (violations.length > 0) {
          lines.push(`AutoMod violations on record: ${violations.length}`);
          for (const violation of violations.slice(-5)) {
            lines.push(`- <t:${Math.floor(violation.at / 1000)}:R>: ${(violation.types || []).join(', ')} - action: ${violation.action || 'none'} - ${String(violation.reason || '').slice(0, 120)}`);
          }
        }
        if (cases.length > 0) {
          lines.push(`Moderation cases: ${cases.length}`);
          for (const c of cases.slice(0, 5)) {
            lines.push(`- Case #${c.caseId}: ${c.action} by ${c.executor || 'moderator'} - ${String(c.reason || '').slice(0, 120)}`);
          }
        }
      }
      return { ok: true, text: lines.join('\n') };
    }
    case 'get_status': {
      const enabled = Object.entries(config.features || {}).filter(([, f]) => f.enabled).map(([k]) => getFeatureLabel(k));
      const lines = [
        `Setup completed: ${config.setupCompleted ? 'yes' : 'no'}`,
        `Timezone: ${config.timezone}`,
        `Automation enabled features (${enabled.length}): ${enabled.join(', ') || 'none'}`,
        `AutoMod: ${config.moderation?.enabled ? 'on' : 'off'}${config.moderation?.dryRun ? ' (dry run)' : ''}; escalation steps: ${(config.moderation?.escalation || []).map((s) => `${s.strikes}x ${s.action}`).join(', ')}`,
        `Lockdown: ${config.moderation?.lockdown?.active ? 'ACTIVE' : 'off'}; Raid mode: ${config.moderation?.raid?.active ? 'ACTIVE' : 'off'}`,
        `AI: ${config.ai?.enabled ? 'enabled' : 'disabled'}, Gemini key: ${isGeminiConfigured() ? 'configured' : 'not configured'}`,
        `Mapped channels: ${Object.keys(config.channels || {}).length}`,
      ];
      return { ok: true, text: lines.join('\n') };
    }
    default:
      return { ok: false, text: 'I did not understand that request. Try: "Create a VIP role", "Change the movie recommendation channel to #movie-recommendations", "Post an announcement about ...", "How many people joined this week?", "Disable automatic movie recommendations", or "Explain why @member received a warning".' };
  }
}

/**
 * Interpret an admin message and either execute a read-only action or
 * create a pending confirmation for a mutating action.
 */
export async function handleAdminRequest({ client, guild, member, text, config }) {
  if (!isAdminMember(member)) {
    return { type: 'error', text: 'Only administrators can use admin AI actions.' };
  }
  if (!config.ai?.enabled || !config.ai?.adminEnabled) {
    return { type: 'error', text: 'AI administration is disabled. Enable it with /ai settings enabled:true.' };
  }

  let action;
  let aiReply = null;
  let interpretedBy = 'rules';

  if (isGeminiConfigured()) {
    try {
      const limits = await checkAiLimits(client, guild.id, member.id, config);
      if (!limits.allowed) return { type: 'error', text: 'AI limit reached. Please wait a moment and try again.' };
      const context = await buildAdminContext(guild, config);
      const { data } = await geminiJson({
        lucaConfig: config,
        systemPrompt: `${ADMIN_SYSTEM_PROMPT}\n\nCURRENT SERVER CONTEXT:\n${context}`,
        prompt: `Administrator request: ${String(text).slice(0, 1500)}`,
        temperature: 0.1,
        maxOutputTokens: 600,
      });
      action = validateAdminAction(data);
      aiReply = typeof data.reply === 'string' ? data.reply.slice(0, 300) : null;
      interpretedBy = 'gemini';
      if (action.invalid) {
        return { type: 'error', text: `${aiReply ? `${aiReply}\n` : ''}I could not run that safely: ${action.invalid}`, interpretedBy };
      }
    } catch (error) {
      logger.warn(`[LUCA AI] Admin interpretation via Gemini failed, using rules: ${error.message}`);
      action = ruleBasedAdminIntent(text, guild, config);
    }
  } else {
    action = ruleBasedAdminIntent(text, guild, config);
  }

  if (action.invalid) {
    return { type: 'error', text: action.invalid, interpretedBy };
  }
  if (action.action === 'unknown') {
    return { type: 'reply', text: 'I did not understand that request. Try one of these:\n- Create a VIP role\n- Set up a daily movie recommendation\n- Change the movie recommendation channel to #movie-recommendations\n- Post an announcement about the new LUCA FX update\n- How many people joined this week?\n- Create a poll for this weekend\n- Disable automatic movie recommendations\n- Explain why @member received a warning\n- Schedule an event for 2026-12-25T18:00:00Z', interpretedBy };
  }

  if (READ_ONLY_ACTIONS.has(action.action)) {
    const result = await executeAdminAction({ client, guild, member, action, config });
    return { type: 'reply', text: `${aiReply ? `${aiReply}\n\n` : ''}${result.text}`, interpretedBy, action };
  }

  // Mutation: store pending and require confirmation.
  const pending = await getPending(client, guild.id);
  const entry = {
    id: `ai_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    type: 'ai_action',
    status: 'pending',
    action,
    requestedBy: member.id,
    requestedTag: member.user?.tag || member.id,
    originalText: String(text).slice(0, 500),
    preview: describeAdminAction(action),
    aiReply: aiReply ? aiReply.slice(0, 300) : null,
    createdAt: Date.now(),
    expiresAt: Date.now() + 15 * 60000,
  };
  pending.push(entry);
  await savePending(client, guild.id, pending);
  return { type: 'confirm', pending: entry, interpretedBy, action };
}

/**
 * Called from the confirm button handler. Executes the pending admin action when approved.
 */
export async function confirmPendingAiAction(client, guildId, pendingId, approve, moderator) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { ok: false, error: 'Server is not available.' };
  if (!isAdminMember(moderator)) return { ok: false, error: 'Only administrators can confirm this action.' };

  const pending = await getPending(client, guildId);
  const index = pending.findIndex((item) => item.id === pendingId && item.type === 'ai_action');
  if (index === -1) return { ok: false, error: 'This pending action no longer exists.' };
  const item = pending[index];
  if (item.status !== 'pending') return { ok: false, error: `This action was already ${item.status}.` };
  if (Date.now() > item.expiresAt) {
    pending[index] = { ...item, status: 'expired' };
    await savePending(client, guildId, pending);
    return { ok: false, error: 'This confirmation expired. Ask again.' };
  }
  if (!isAdminMember(moderator)) return { ok: false, error: 'Only administrators can confirm this action.' };

  pending[index] = { ...item, status: approve ? 'approved' : 'denied', resolvedBy: moderator.id, resolvedAt: Date.now() };
  await savePending(client, guildId, pending);

  if (!approve) {
    return { ok: true, approved: false, text: `Action cancelled: ${item.preview}` };
  }

  const config = await getLucaConfig(client, guildId);
  try {
    const result = await executeAdminAction({ client, guild, member: moderator, action: item.action, config });
    return { ok: result.ok, approved: true, text: result.text };
  } catch (error) {
    logger.error(`[LUCA AI] Admin action failed: ${error.message}`);
    return { ok: false, approved: true, text: `Action failed: ${error.message}` };
  }
}

export { isModeratorMember };
