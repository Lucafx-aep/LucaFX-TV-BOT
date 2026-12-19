// Live Discord server discovery and channel mapping for LUCA FX.
// Mapping is by live guild IDs first, then by normalized channel names.

import { ChannelType, PermissionsBitField } from 'discord.js';
import { SERVER_TEMPLATE, TEMPLATE_CHANNELS, TEMPLATE_CATEGORIES, getFeatureLabel } from '../../config/luca.js';

export function normalizeName(name = '') {
  return String(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/[_|]+/g, ' ')
    .replace(/[-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function isTextChannel(channel) {
  return Boolean(channel && (
    channel.type === ChannelType.GuildText ||
    channel.type === ChannelType.GuildAnnouncement ||
    channel.type === ChannelType.PublicThread ||
    channel.type === ChannelType.PrivateThread ||
    channel.type === ChannelType.AnnouncementThread
  ));
}

export function isVoiceChannel(channel) {
  return Boolean(channel && (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice));
}

export function buildTemplateIndex() {
  /**
   * Full normalized template names per key. Includes the base channel name and the
   * category-qualified name so "announcements" can be told apart from "vip-announcements".
   */
  const map = new Map();
  for (const entry of TEMPLATE_CHANNELS) {
    const base = normalizeName(entry.name);
    map.set(entry.key, { ...entry, normalized: base, normalizedBase: normalizeName(entry.name.replace(/^[^\w]+/, '')) });
  }
  return map;
}

const TEMPLATE_INDEX = buildTemplateIndex();

export function getTemplateChannel(key) {
  return TEMPLATE_INDEX.get(key) || null;
}

/**
 * Match one template channel against live guild channels.
 * Returns { channel, ambiguous } — ambiguous matches are not auto-applied unless forced.
 */
export function matchTemplateChannel(guild, templateKey) {
  const template = TEMPLATE_INDEX.get(templateKey);
  if (!template) return { channel: null, ambiguous: false };

  const wantText = template.type !== 'voice';
  const candidates = [...guild.channels.cache.values()].filter((channel) => {
    const isCategoryOrOther = channel.type === ChannelType.GuildCategory;
    if (isCategoryOrOther) return false;
    return wantText ? isTextChannel(channel) : isVoiceChannel(channel);
  });

  const target = template.normalized;
  const exact = candidates.filter((channel) => normalizeName(channel.name) === target);
  const usableExact = exact.filter((channel) => {
    if (!channel.parentId) return true;
    const cat = guild.channels.cache.get(channel.parentId);
    return !cat || normalizeName(cat.name) === normalizeName(template.categoryName);
  });

  if (usableExact.length === 1) return { channel: usableExact[0], ambiguous: false };
  if (usableExact.length > 1) {
    // Prefer the one inside the expected category; otherwise report ambiguity.
    const inCategory = usableExact.filter((channel) => {
      const cat = guild.channels.cache.get(channel.parentId);
      return cat && normalizeName(cat.name) === normalizeName(template.categoryName);
    });
    if (inCategory.length === 1) return { channel: inCategory[0], ambiguous: false };
    return { channel: null, ambiguous: true };
  }

  // Fallback: endsWith on normalized name (channel renamed like "welcome-lucafx").
  const fuzzy = candidates.filter((channel) => {
    const norm = normalizeName(channel.name);
    return norm.endsWith(target) || target.endsWith(norm);
  });
  if (fuzzy.length === 1) return { channel: fuzzy[0], ambiguous: false };
  return { channel: null, ambiguous: fuzzy.length > 1 };
}

export function matchTemplateCategory(guild, categoryKey) {
  const template = TEMPLATE_CATEGORIES.find((cat) => cat.key === categoryKey);
  if (!template) return null;
  const target = normalizeName(template.name);
  const categories = [...guild.channels.cache.values()].filter((c) => c.type === ChannelType.GuildCategory);
  const exact = categories.find((c) => normalizeName(c.name) === target);
  if (exact) return exact;
  const fuzzy = categories.filter((c) => normalizeName(c.name).includes(target));
  return fuzzy.length === 1 ? fuzzy[0] : null;
}

/**
 * Resolve a channel from an ID, mention, template key, or (partial) name.
 */
export function resolveChannel(guild, input) {
  if (!guild || input === null || input === undefined || input === '') return null;
  const raw = String(input).trim();
  if (/^<#\d+>$/.test(raw)) {
    return guild.channels.cache.get(raw.replace(/[^\d]/g, '')) || null;
  }
  if (/^\d{15,25}$/.test(raw)) {
    return guild.channels.cache.get(raw) || null;
  }
  const asKey = TEMPLATE_INDEX.get(raw.toLowerCase());
  if (asKey) {
    const live = guild.channels.cache.get(guild.client?.lucaResolvedChannels?.get?.(guild.id)?.get?.(raw) || '');
    if (live) return live;
  }
  const norm = normalizeName(raw);
  if (!norm) return null;
  const channels = [...guild.channels.cache.values()];
  const exact = channels.find((c) => normalizeName(c.name) === norm);
  if (exact) return exact;
  const partial = channels.filter((c) => normalizeName(c.name).includes(norm));
  return partial.length === 1 ? partial[0] : null;
}

/**
 * Resolve the destination channel for an automation feature.
 * Order: explicit feature.channelId -> config.channels[channelKey] -> live name match.
 */
export function resolveFeatureChannel(guild, config, featureKey, fallbackChannelKey = null) {
  const feature = config?.features?.[featureKey];
  const key = feature?.channelKey || fallbackChannelKey || '';
  const candidates = [
    feature?.channelId,
    config?.channels?.[key],
  ];
  for (const id of candidates) {
    if (!id) continue;
    const channel = guild.channels.cache.get(String(id));
    if (channel) return channel;
  }
  if (key && TEMPLATE_INDEX.has(key)) {
    const { channel } = matchTemplateChannel(guild, key);
    if (channel) return channel;
  }
  return null;
}

export function getChannelKeyLabel(key) {
  const entry = TEMPLATE_INDEX.get(key);
  return entry ? `${entry.name} (${entry.key})` : key;
}

export function getCategoryKeyLabel(key) {
  const entry = TEMPLATE_CATEGORIES.find((cat) => cat.key === key);
  return entry ? `${entry.name} (${key})` : key;
}

export function listGuildTextChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => isTextChannel(channel))
    .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
}

export const REQUIRED_BOT_PERMISSIONS = [
  { flag: PermissionsBitField.Flags.ViewChannel, label: 'View Channels', why: 'Read and resolve channels.' },
  { flag: PermissionsBitField.Flags.SendMessages, label: 'Send Messages', why: 'Post welcome, automation and AI replies.' },
  { flag: PermissionsBitField.Flags.EmbedLinks, label: 'Embed Links', why: 'Send rich embeds (movies, trailers, logs, tickets).' },
  { flag: PermissionsBitField.Flags.ReadMessageHistory, label: 'Read Message History', why: 'Ticket transcripts, AI replies, mod context.' },
  { flag: PermissionsBitField.Flags.ManageMessages, label: 'Manage Messages', why: 'Delete spam, invite and link spam.' },
  { flag: PermissionsBitField.Flags.ModerateMembers, label: 'Timeout Members', why: 'Auto-moderation timeouts.' },
  { flag: PermissionsBitField.Flags.KickMembers, label: 'Kick Members', why: 'Escalation kicks and /kick.' },
  { flag: PermissionsBitField.Flags.BanMembers, label: 'Ban Members', why: 'Escalation bans and /ban.' },
  { flag: PermissionsBitField.Flags.ManageRoles, label: 'Manage Roles', why: 'Create roles, verification and level role rewards.' },
  { flag: PermissionsBitField.Flags.ManageChannels, label: 'Manage Channels', why: 'Tickets, lockdown channel overrides, counters.' },
  { flag: PermissionsBitField.Flags.AddReactions, label: 'Add Reactions', why: 'Reaction roles and watch party reactions.' },
  { flag: PermissionsBitField.Flags.AttachFiles, label: 'Attach Files', why: 'Ticket transcripts and exports.' },
];

export function checkBotPermissions(guild, me = guild.members.me) {
  const missing = [];
  const granted = [];
  if (!me) return { missing: REQUIRED_BOT_PERMISSIONS, granted, me: null };
  for (const perm of REQUIRED_BOT_PERMISSIONS) {
    if (me.permissions.has(perm.flag)) granted.push(perm.label);
    else missing.push(perm);
  }
  return { missing, granted, me };
}

/**
 * Inspect the live server and compute what the mapping would be.
 * Never creates or modifies anything.
 */
export function computeServerMapping(guild) {
  const categories = {};
  const missingCategories = [];
  for (const template of TEMPLATE_CATEGORIES) {
    const live = matchTemplateCategory(guild, template.key);
    if (live) categories[template.key] = live.id;
    else missingCategories.push(template);
  }

  const channels = {};
  const missing = [];
  const ambiguous = [];
  for (const template of TEMPLATE_CHANNELS) {
    const { channel, ambiguous: isAmbiguous } = matchTemplateChannel(guild, template.key);
    if (channel) channels[template.key] = channel.id;
    else if (isAmbiguous) ambiguous.push(template);
    else missing.push(template);
  }

  return { categories, channels, missing, ambiguous, missingCategories };
}

export function buildServerSnapshot(guild) {
  const mapping = computeServerMapping(guild);
  const roles = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id)
    .sort((a, b) => b.position - a.position)
    .map((role) => ({ id: role.id, name: role.name, members: role.members?.size ?? null, managed: role.managed }));

  const permissions = checkBotPermissions(guild);

  return {
    guild: { id: guild.id, name: guild.name, memberCount: guild.memberCount, ownerId: guild.ownerId },
    categories: [...guild.channels.cache.values()]
      .filter((c) => c.type === ChannelType.GuildCategory)
      .map((c) => ({ id: c.id, name: c.name })),
    mapping,
    roles,
    permissions,
    stats: {
      textChannels: listGuildTextChannels(guild).length,
      categories: guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory).size,
      roles: roles.length,
    },
  };
}

export function summarizeFeatureChannels(guild, config) {
  return Object.keys(config.features || {}).map((key) => {
    const channel = resolveFeatureChannel(guild, config, key);
    return {
      key,
      label: getFeatureLabel(key),
      enabled: Boolean(config.features[key]?.enabled),
      channelId: channel?.id || null,
      channelName: channel ? `#${channel.name}` : null,
      channelKey: config.features[key]?.channelKey || null,
    };
  });
}

export { SERVER_TEMPLATE, TEMPLATE_CHANNELS, TEMPLATE_CATEGORIES };
