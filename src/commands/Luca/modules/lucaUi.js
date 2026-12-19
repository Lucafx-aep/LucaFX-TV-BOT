// Shared helpers for LUCA FX slash commands and setup buttons.

import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, PermissionsBitField, ChannelType, MessageFlags,
} from 'discord.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { getGuildConfig, updateGuildConfig } from '../../../services/config/guildConfig.js';
import { saveWelcomeConfig, saveLevelingConfig, getLevelingConfig } from '../../../utils/database.js';
import {
  DEFAULT_ROLES, FEATURE_DEFINITIONS, TEMPLATE_CHANNELS, LUCA_BRAND, getFeatureLabel,
} from '../../../config/luca.js';
import {
  buildServerSnapshot, computeServerMapping, checkBotPermissions, resolveFeatureChannel, isTextChannel,
  listGuildTextChannels, normalizeName, SERVER_TEMPLATE,
} from '../../../services/luca/channels.js';
import { isAdminMember } from '../../../services/luca/permissions.js';
import { getLucaConfig, updateLucaConfig, lucaKey } from '../../../services/luca/store.js';
import { parseHHMM, isValidTimeZone } from '../../../services/luca/scheduler.js';
import { isGeminiConfigured, getGeminiPublicStatus } from '../../../services/luca/gemini.js';

export const EPHEMERAL = { flags: MessageFlags.Ephemeral };
export const DONE = { content: '\u200b' };

export function isAdminInteraction(interaction) {
  return isAdminMember(interaction.member);
}

export async function denyIfNotAdmin(interaction) {
  if (isAdminInteraction(interaction)) return false;
  if (!interaction.deferred && !interaction.replied) {
    await interaction.reply({ embeds: [createEmbed({ title: 'Permission needed', description: 'You need Administrator or Manage Server to use this command.', color: 'error' })], ...EPHEMERAL }).catch(() => {});
  }
  return true;
}

export function findModLogChannel(guild, lucaConfig, guildConfig) {
  const existing = lucaConfig?.moderation?.logChannelId || guildConfig?.logging?.channels?.audit;
  if (existing && guild.channels.cache.get(String(existing))) return guild.channels.cache.get(String(existing));
  const me = guild.members.me;
  const candidates = guild.channels.cache.filter((channel) => {
    if (channel.type !== ChannelType.GuildText) return false;
    const norm = normalizeName(channel.name);
    if (!/(modlog|modlogs|moderationlog|stafflog|auditlog|stafflogs)/.test(norm)) return false;
    const everyoneOverwrite = channel.permissionOverwrites?.cache?.get(guild.roles.everyone.id);
    return Boolean(everyoneOverwrite && !channel.permissionsFor(guild.roles.everyone)?.has?.(PermissionFlagsBits.ViewChannel));
  });
  if (candidates.size > 0) return candidates.first();
  // Fall back to a non-public staff channel mapped from the template.
  for (const key of ['staff-contact', 'report-issue', 'vip-feedback']) {
    const id = lucaConfig?.channels?.[key];
    const channel = id ? guild.channels.cache.get(id) : null;
    if (channel && me && !channel.permissionsFor(guild.roles.everyone)?.has?.(PermissionFlagsBits.ViewChannel)) return channel;
  }
  return null;
}

/**
 * Discover and save guild<->template ID mapping. Idempotent: never creates channels.
 */
export async function applyChannelMapping(client, guild, actorId = null) {
  const current = await getLucaConfig(client, guild.id);
  const mapping = computeServerMapping(guild);
  const channels = { ...current.channels, ...mapping.channels };
  const categories = { ...current.categories, ...mapping.categories };

  // Drop stale IDs that no longer exist in the guild.
  for (const [key, id] of Object.entries(channels)) {
    if (!guild.channels.cache.has(id)) delete channels[key];
  }
  for (const [key, id] of Object.entries(categories)) {
    if (!guild.channels.cache.has(id)) delete categories[key];
  }

  const patch = { channels, categories };
  const updated = await updateLucaConfig(client, guild.id, patch);
  return { config: updated, mapping, mappedCount: Object.keys(channels).length };
}

/**
 * Create any missing default LUCA roles. Never duplicates, never grants Administrator.
 */
export async function createMissingDefaultRoles(client, guild, actorId = null) {
  const config = await getLucaConfig(client, guild.id);
  const created = [];
  const existing = [];
  const failed = [];
  const rolesPatch = { ...(config.roles || {}) };

  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    for (const def of DEFAULT_ROLES) {
      const found = guild.roles.cache.find((r) => r.name.toLowerCase() === def.name.toLowerCase());
      if (found) { existing.push(found.name); rolesPatch[def.key] = found.id; } else failed.push(`${def.name} (missing Manage Roles permission)`);
    }
    await updateLucaConfig(client, guild.id, { roles: rolesPatch });
    return { created, existing, failed };
  }

  for (const def of DEFAULT_ROLES) {
    let role = guild.roles.cache.find((r) => r.name.toLowerCase() === def.name.toLowerCase());
    if (role) {
      existing.push(role.name);
      rolesPatch[def.key] = role.id;
      continue;
    }
    try {
      const permissions = new PermissionsBitField();
      for (const permName of def.permissions || []) {
        if (permName === 'Administrator') continue; // never auto-grant Administrator
        if (PermissionFlagsBits[permName]) permissions.add(PermissionFlagsBits[permName]);
      }
      role = await guild.roles.create({
        name: def.name,
        color: def.color || null,
        hoist: Boolean(def.hoist),
        mentionable: Boolean(def.mentionable),
        permissions,
        reason: `LUCA FX setup${actorId ? ` by ${actorId}` : ''}`,
      });
      created.push(role.name);
      rolesPatch[def.key] = role.id;
    } catch (error) {
      failed.push(`${def.name} (${error.message})`);
    }
  }

  await updateLucaConfig(client, guild.id, { roles: rolesPatch });
  return { created, existing, failed };
}

/**
 * Configure welcome, logging, mod role and leveling using existing bot systems.
 * Safe to call multiple times.
 */
export async function configureGuildIntegration(client, guild, actorId = null) {
  const config = await getLucaConfig(client, guild.id);
  const guildConfig = await getGuildConfig(client, guild.id);
  const modLog = findModLogChannel(guild, config, guildConfig);
  const welcomeChannel = config.channels.welcome ? guild.channels.cache.get(config.channels.welcome) : null;
  const roles = config.roles || {};

  const guildPatch = {};
  if (roles.moderator) guildPatch.modRole = roles.moderator;
  if (modLog) guildPatch.logChannelId = modLog.id;
  if (welcomeChannel) guildPatch.welcomeChannel = welcomeChannel.id;
  if (Object.keys(guildPatch).length > 0) {
    await updateGuildConfig(client, guild.id, guildPatch);
  }

  // Logging channel (audit)
  if (modLog) {
    await updateGuildConfig(client, guild.id, {
      logging: {
        ...(guildConfig.logging || {}),
        enabled: true,
        channels: { ...(guildConfig.logging?.channels || {}), audit: modLog.id },
      },
    });
  }

  // Welcome system (existing TitanBot welcome pipeline)
  const welcomeChannelId = welcomeChannel?.id || config.welcome.channelId || null;
  const welcomeMessage = String(config.welcome.message || 'Welcome {user} to **{server}**!')
    .replace('{rulesChannel}', config.channels['server-rules'] || config.channels['rules-and-faq'] || '')
    .replace('{introChannel}', config.channels['introduction-corner'] || config.channels['introductions'] || '');
  const roleIds = [roles.member].filter(Boolean);
  await saveWelcomeConfig(client, guild.id, {
    enabled: Boolean(config.welcome.enabled && welcomeChannelId),
    channelId: welcomeChannelId,
    welcomeMessage,
    welcomePing: false,
    roleIds,
    welcomeEmbed: {
      title: 'Welcome to LUCA FX!',
      description: welcomeMessage,
      color: '#EB459E',
      thumbnail: true,
      footer: 'LUCA FX Community',
    },
  }).catch((error) => logger.warn(`[LUCA Setup] Welcome config not saved: ${error.message}`));

  // Leveling (existing XP system) with level-up channel
  try {
    const leveling = await getLevelingConfig(client, guild.id);
    const levelChannelId = config.channels['level-up-rewards'] || leveling.levelUpChannel || null;
    const levelingPatch = {
      ...leveling,
      enabled: leveling.enabled ?? true,
      levelUpChannel: levelChannelId,
      levelUpMessages: leveling.levelUpMessages ?? true,
    };
    if (!leveling.roles || Object.keys(leveling.roles).length === 0) levelingPatch.roles = {};
    if (!leveling.milestones || Object.keys(leveling.milestones).length === 0) levelingPatch.milestones = {};
    if (levelingPatch.enabled !== leveling.enabled || levelingPatch.levelUpChannel !== leveling.levelUpChannel) {
      await saveLevelingConfig(client, guild.id, levelingPatch);
    }
  } catch (error) {
    logger.warn(`[LUCA Setup] Leveling config not saved: ${error.message}`);
  }

  const patch = {
    setupCompleted: true,
    setupCompletedAt: new Date().toISOString(),
    setupBy: actorId,
    welcome: { enabled: config.welcome.enabled, channelId: welcomeChannelId, autoRoleId: roles.member || null },
    autoRoleId: roles.member || config.autoRoleId || null,
    moderation: { logChannelId: modLog?.id || config.moderation.logChannelId || null },
  };
  if (roles.vip) patch.roles = { vip: roles.vip };
  const updated = await updateLucaConfig(client, guild.id, patch);
  return { config: updated, modLog, welcomeChannel, roleIds, guildConfig };
}

export function buildSetupOverview(guild, config, guildConfig) {
  const snapshot = buildServerSnapshot(guild);
  const { mapping, permissions, roles } = snapshot;
  const mappedCount = Object.values(config.channels || {}).filter((id) => guild.channels.cache.has(id)).length;
  const liveChannelsMapped = Object.keys(mapping.channels).length;
  const missingNames = mapping.missing.map((entry) => `${entry.name} (${entry.key})`);
  const ambiguousNames = mapping.ambiguous.map((entry) => `${entry.name} (${entry.key})`);
  const roleStatus = DEFAULT_ROLES.map((def) => {
    const found = guild.roles.cache.find((r) => r.name.toLowerCase() === def.name.toLowerCase());
    return `${found ? 'OK' : 'Missing'}: ${def.name}`;
  });
  const modLog = findModLogChannel(guild, config, guildConfig);
  const aiStatus = getGeminiPublicStatus();

  const fields = [
    { name: 'Server', value: `${guild.name} (${guild.id})\nMembers: ${guild.memberCount}\nTimezone: ${config.timezone}`, inline: true },
    { name: 'Bot permissions', value: permissions.missing.length === 0 ? 'All required permissions present.' : `Missing (${permissions.missing.length}): ${permissions.missing.map((p) => p.label).join(', ')}`, inline: true },
    { name: 'Channel mapping (preview)', value: `Matched in server: ${liveChannelsMapped}/${TEMPLATE_CHANNELS.length} channels, ${Object.keys(mapping.categories).length}/${SERVER_TEMPLATE.length} categories.\nSaved mappings: ${mappedCount}.`, inline: false },
    { name: 'Missing channels (not created)', value: missingNames.length === 0 ? 'None - every screenshot channel was found.' : `${missingNames.slice(0, 15).join(', ')}${missingNames.length > 15 ? ` ... +${missingNames.length - 15} more` : ''}`, inline: false },
  ];
  if (ambiguousNames.length > 0) {
    fields.push({ name: 'Ambiguous channel names (left unmapped)', value: ambiguousNames.slice(0, 10).join(', '), inline: false });
  }
  fields.push({ name: 'Roles', value: `${roleStatus.join(' | ')}\nExisting roles in server: ${roles.length}`, inline: false });
  fields.push({ name: 'Moderation log', value: modLog ? `<#${modLog.id}>` : 'Not found. Set it with /config modlog or mapping a staff-only channel.', inline: true });
  fields.push({ name: 'Welcome channel', value: config.channels.welcome ? `<#${config.channels.welcome}>` : 'Not mapped yet', inline: true });
  fields.push({ name: 'AI (Gemini)', value: aiStatus.configured ? `Key configured. Default model: ${aiStatus.model}` : 'GEMINI_API_KEY not set (bot works without it).', inline: false });
  fields.push({ name: 'Setup status', value: config.setupCompleted ? `Completed ${config.setupCompletedAt || ''}` : 'Not completed yet. Steps: 1) Apply mapping 2) Create missing roles 3) Finish setup.', inline: false });

  const embed = createEmbed({
    title: 'LUCA FX Setup Wizard',
    description: 'Nothing on your server is changed until you press a button below. Running setup again is safe and will not create duplicates.',
    color: 'primary',
    fields,
  });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('luca_setup:apply').setLabel('1. Apply mapping & save').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('luca_setup:roles').setLabel('2. Create missing roles').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('luca_setup:finish').setLabel('3. Finish setup').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('luca_setup:cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );

  return { embed, row, snapshot };
}

export function buildConfigOverview(guild, config, guildConfig = null) {
  const resolved = Object.entries(config.features || {}).map(([key, feature]) => {
    const channel = resolveFeatureChannel(guild, config, key);
    const def = FEATURE_DEFINITIONS[key];
    const freq = feature.frequency === 'weekly'
      ? `weekly[${(feature.daysOfWeek || []).join(',')}]`
      : feature.frequency === 'interval' ? `every ${feature.intervalDays}d` : 'daily';
    return `- ${feature.enabled ? 'ON ' : 'OFF'} **${def?.label || key}** (${key}) -> ${channel ? `<#${channel.id}>` : `\`${feature.channelKey || def?.channelKey}\` (not mapped)`} | ${freq} ${feature.time}${feature.requireApproval ? ' | approval' : ''}`;
  });

  const mapped = Object.entries(config.channels || {}).filter(([, id]) => guild.channels.cache.has(id)).length;
  const modLog = config.moderation?.logChannelId ? `<#${config.moderation.logChannelId}>` : 'not set';
  const fields = [
    { name: 'Server defaults', value: `Timezone: **${config.timezone}**\nSetup completed: **${config.setupCompleted ? 'yes' : 'no'}**\nChannels mapped: **${mapped}/${TEMPLATE_CHANNELS.length}**`, inline: true },
    { name: 'Moderation', value: `AutoMod: **${config.moderation?.enabled ? 'ON' : 'OFF'}**${config.moderation?.dryRun ? ' (dry-run)' : ''}\nMod log: ${modLog}\nLockdown: ${config.moderation?.lockdown?.active ? 'ACTIVE' : 'off'} | Raid: ${config.moderation?.raid?.active ? 'ACTIVE' : 'off'}`, inline: true },
    { name: 'AI', value: `Enabled: **${config.ai?.enabled ? 'yes' : 'no'}** | Member chat: **${config.ai?.memberChatEnabled ? 'yes' : 'no'}** | Admin actions: **${config.ai?.adminEnabled ? 'yes' : 'no'}**\nGemini key: **${isGeminiConfigured() ? 'configured' : 'not set'}** (${getGeminiPublicStatus().model})`, inline: false },
    { name: 'Automation features', value: resolved.join('\n').slice(0, 1024) },
  ];
  if (config.moderation?.logChannelId && config.welcome?.channelId) {
    fields.push({ name: 'Welcome', value: `<#${config.welcome.channelId}> | auto role: ${config.welcome.autoRoleId ? `<@&${config.welcome.autoRoleId}>` : 'none'} | enabled: ${config.welcome.enabled ? 'yes' : 'no'}`, inline: false });
  }
  return createEmbed({
    title: 'LUCA FX Configuration',
    description: 'Use /config to change settings, /schedule to manage automation, /automod for protection, /setup for the wizard.',
    color: 'info',
    fields,
  });
}

/**
 * Apply a sanitized patch to one automation feature.
 */
export async function updateFeatureConfig(client, guildId, featureKey, input) {
  if (!FEATURE_DEFINITIONS[featureKey]) {
    return { ok: false, error: `Unknown feature: ${featureKey}` };
  }
  const patch = {};
  if (typeof input.enabled === 'boolean') patch.enabled = input.enabled;
  if (typeof input.requireApproval === 'boolean') patch.requireApproval = input.requireApproval;
  if (input.channelId) patch.channelId = input.channelId;
  if (input.time) {
    if (!parseHHMM(input.time)) return { ok: false, error: 'Time must be HH:MM in 24-hour format.' };
    patch.time = input.time.length === 4 ? `0${input.time}` : input.time;
  }
  if (input.frequency) {
    if (!['daily', 'weekly', 'interval'].includes(input.frequency)) return { ok: false, error: 'Frequency must be daily, weekly or interval.' };
    patch.frequency = input.frequency;
  }
  if (Number.isFinite(Number(input.intervalDays))) patch.intervalDays = Math.min(Math.max(Number(input.intervalDays), 1), 30);
  if (typeof input.days === 'string' && input.days.trim()) {
    const days = input.days.split(',').map((d) => Number(d.trim())).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    if (days.length === 0) return { ok: false, error: 'Days must be numbers 0-6 separated by commas (0 = Sunday).' };
    patch.daysOfWeek = days;
  }
  if (input.timezone) {
    if (!isValidTimeZone(input.timezone)) return { ok: false, error: `Unknown timezone: ${input.timezone}` };
    patch.timezone = input.timezone;
  }
  if (input.quietStart !== undefined || input.quietEnd !== undefined) {
    const start = input.quietStart || null;
    const end = input.quietEnd || null;
    if (start && !parseHHMM(start)) return { ok: false, error: 'Quiet start must be HH:MM.' };
    if (end && !parseHHMM(end)) return { ok: false, error: 'Quiet end must be HH:MM.' };
    patch.quietHours = { start, end };
  }

  const updated = await updateLucaConfig(client, guildId, { features: { [featureKey]: patch } });
  return { ok: true, config: updated, patch };
}

export function featureChoices() {
  return Object.entries(FEATURE_DEFINITIONS).map(([key, def]) => ({ name: `${def.label} (${key})`.slice(0, 100), value: key }));
}

export { LUCA_BRAND, getFeatureLabel, isGeminiConfigured, isTextChannel, listGuildTextChannels, lucaKey };
