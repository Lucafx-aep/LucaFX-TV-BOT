// LUCA FX automatic moderation engine.
// Deterministic checks first. AI review only adds flags; it never punishes alone.

import { PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { createEmbed } from '../../utils/embeds.js';
import { logModerationAction, getModerationCases } from '../../utils/moderation.js';
import { WarningService } from '../moderation/warningService.js';
import { getGuildConfig } from '../config/guildConfig.js';
import { isModeratorMember, canBotActOn } from './permissions.js';
import {
  getLucaConfig, updateLucaConfig, getViolations, saveViolations,
  getPending, savePending, getAppeals, saveAppeals, appendJoinLog,
} from './store.js';

const URL_REGEX = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const INVITE_REGEX = /\b(?:discord(?:app)?\.com\/invite|discord\.gg|discord\.me|dsc\.gg|dis\.gd)\/([a-zA-Z0-9-_]{2,32})/gi;
const SHORTENER_HOSTS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'cutt.ly', 'rb.gy', 'is.gd', 'shorturl.at', 'tiny.cc',
  'ow.ly', 'buff.ly', 'adf.ly', 'shorte.st', 'bit.do', 'soo.gd', 'clck.ru', 'v.gd', 's.id', 'lnk.to',
  'rebrand.ly', 't.ly', 'shrtco.de', '9qr.de', 'bl.ink', 'snip.ly',
]);
const SUSPICIOUS_HOST_PATTERNS = [
  /^xn--/i, /discord.*(nitro|gift|free)/i, /free.*nitro/i, /steamcommun.*(gift|free|ru)/i,
  /nitro.*(gift|free|claim)/i, /discord-app/i, /dlscord/i, /disc0rd/i, /stearncommunit/i, /airdrop/i,
  /claim.*(gift|reward)/i, /(bit\.ly|tinyurl)\./i,
];
const IP_HOST_REGEX = /^\d{1,3}(\.\d{1,3}){3}$/;

const floodHistory = new Map(); // guildId:userId -> [{at, content}]
const joinHistory = new Map(); // guildId -> [timestamps]
const dryRunNotice = new Map();

export function resetAutomodMemory() {
  floodHistory.clear();
  joinHistory.clear();
  dryRunNotice.clear();
}

export function extractUrls(content) {
  const matches = String(content || '').match(URL_REGEX) || [];
  return matches.map((raw) => {
    try {
      const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
      return { raw, host: url.hostname.toLowerCase().replace(/^www\./, ''), href: url.href };
    } catch {
      return null;
    }
  }).filter(Boolean);
}

export function extractInviteCodes(content) {
  const codes = [];
  let match;
  const regex = new RegExp(INVITE_REGEX.source, 'gi');
  while ((match = regex.exec(String(content || ''))) !== null) {
    codes.push(match[1]);
  }
  return codes;
}

export function hostMatches(host, domain) {
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  return host === d || host.endsWith(`.${d}`);
}

/**
 * Pure content analysis. Returns a list of violation descriptors.
 */
export function analyzeContent(content, rules = {}, context = {}) {
  const findings = [];
  const text = String(content || '');
  const lower = text.toLowerCase();

  // Invite links
  if (rules.invites?.enabled) {
    const codes = extractInviteCodes(text);
    const allowCodes = new Set((rules.invites.allowCodes || []).map((c) => String(c).toLowerCase()));
    if (rules.invites.allowOwnServer && context.ownInviteCode) allowCodes.add(String(context.ownInviteCode).toLowerCase());
    const blocked = codes.filter((code) => !allowCodes.has(code.toLowerCase()));
    if (blocked.length > 0) {
      findings.push({ type: 'invite', reason: 'Posted a Discord invite link that is not allowed.', severity: 2, deleteMessage: true, match: blocked.join(', ') });
    }
  }

  // Links
  if (rules.links?.enabled) {
    const urls = extractUrls(text);
    const allowDomains = rules.links.allowDomains || [];
    for (const url of urls) {
      if (url.href.includes('discord.gg/') || url.href.includes('discord.com/invite/')) continue; // handled by invites rule
      const allowed = allowDomains.some((domain) => hostMatches(url.host, domain));
      if (allowed) continue;

      const isShortener = SHORTENER_HOSTS.has(url.host) || [...SHORTENER_HOSTS].some((h) => url.host.endsWith(`.${h}`));
      const isSuspicious = SUSPICIOUS_HOST_PATTERNS.some((pattern) => pattern.test(url.host) || pattern.test(url.href)) || IP_HOST_REGEX.test(url.host) || url.host.includes('xn--');
      if (rules.links.blockShorteners !== false && isShortener) {
        findings.push({ type: 'link', reason: 'Posted a shortened link that hides its destination.', severity: 2, deleteMessage: true, match: url.host });
      } else if (rules.links.blockSuspicious !== false && isSuspicious) {
        findings.push({ type: 'suspicious_link', reason: 'Posted a suspicious or scam-like link.', severity: 3, deleteMessage: true, match: url.host });
      }
    }
  }

  // Mention spam
  if (rules.mentions?.enabled) {
    const max = Number(rules.mentions.maxMentions || 5);
    let count = (context.userMentions ?? 0) + (context.roleMentions ?? 0);
    if (/@everyone|@here/i.test(text)) count += max + 1;
    if (count > max) {
      findings.push({ type: 'mention_spam', reason: `Mentioned ${count} users or roles in one message.`, severity: 2, deleteMessage: true });
    }
  }

  // Profanity
  if (rules.profanity?.enabled && Array.isArray(rules.profanity.words) && rules.profanity.words.length > 0) {
    const hits = rules.profanity.words.filter((word) => {
      const w = String(word || '').trim().toLowerCase();
      if (w.length < 3) return false;
      return new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower);
    });
    if (hits.length > 0) {
      findings.push({ type: 'profanity', reason: 'Used filtered language.', severity: 1, deleteMessage: true, match: hits.slice(0, 3).join(', ') });
    }
  }

  // Excessive caps
  if (rules.caps?.enabled) {
    const letters = text.replace(/[^a-zA-Z]/g, '');
    const minLength = Number(rules.caps.minLength || 12);
    const percent = Number(rules.caps.percent || 70);
    if (letters.length >= minLength) {
      const upper = letters.replace(/[^A-Z]/g, '').length;
      if ((upper / letters.length) * 100 >= percent) {
        findings.push({ type: 'caps', reason: 'Message is mostly capital letters.', severity: 1, deleteMessage: true });
      }
    }
  }

  return findings;
}

/**
 * Stateful flood + duplicate detection.
 */
export function analyzeFlood(guildId, userId, content, rules, now = Date.now()) {
  const findings = [];
  const key = `${guildId}:${userId}`;
  const history = (floodHistory.get(key) || []).filter((entry) => now - entry.at < 120000);
  history.push({ at: now, content: String(content || '').trim().toLowerCase() });
  floodHistory.set(key, history.slice(-50));

  if (rules.spam?.enabled) {
    const windowMs = Number(rules.spam.windowSeconds || 5) * 1000;
    const maxMessages = Number(rules.spam.maxMessages || 5);
    const recent = history.filter((entry) => now - entry.at <= windowMs);
    if (recent.length > maxMessages) {
      findings.push({ type: 'spam', reason: `Sent ${recent.length} messages in ${rules.spam.windowSeconds || 5} seconds.`, severity: 2, deleteMessage: true });
    }
  }

  if (rules.duplicate?.enabled) {
    const windowMs = Number(rules.duplicate.windowSeconds || 30) * 1000;
    const maxRepeats = Number(rules.duplicate.maxRepeats || 3);
    const normalized = String(content || '').trim().toLowerCase();
    if (normalized.length >= 4) {
      const repeats = history.filter((entry) => entry.content === normalized && now - entry.at <= windowMs).length;
      if (repeats >= maxRepeats) {
        findings.push({ type: 'duplicate', reason: `Repeated the same message ${repeats} times.`, severity: 2, deleteMessage: true });
      }
    }
  }

  return findings;
}

/**
 * Pick the escalation step that matches the current strike count.
 * Returns null when no step matches exactly.
 */
export function computeEscalation(violations, escalationSteps, windowHours = 168, now = Date.now()) {
  const windowMs = Number(windowHours || 168) * 3600 * 1000;
  const active = (violations || []).filter((v) => v.dryRun !== true && now - v.at <= windowMs);
  const strikes = active.length;
  const steps = (escalationSteps || []).filter((step) => step && step.action);
  const exact = steps.find((step) => Number(step.strikes) === strikes);
  if (exact) return { step: exact, strikes, active };
  return { step: null, strikes, active };
}

function isExempt(member, config, guildConfig, channelId) {
  if (!member) return true;
  if (member.id === member.guild?.ownerId) return true;
  if (member.id === member.client?.user?.id) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  if (isModeratorMember(member, guildConfig, config)) return true;
  const exemptRoles = [...(config.moderation.exemptRoles || []), guildConfig?.modRole, guildConfig?.adminRole].filter(Boolean);
  if (exemptRoles.some((roleId) => member.roles?.cache?.has?.(roleId))) return true;
  const exemptChannels = [...(config.moderation.exemptChannels || [])];
  if (channelId && exemptChannels.includes(channelId)) return true;
  return false;
}

export function isExemptMember(member, config, guildConfig, channelId) {
  return isExempt(member, config, guildConfig, channelId);
}

export async function getModLogChannel(guild, config, guildConfig) {
  const id = config?.moderation?.logChannelId || guildConfig?.logging?.channels?.audit || null;
  if (!id) return null;
  return guild.channels.cache.get(String(id)) || null;
}

async function sendModLog(guild, config, guildConfig, embed, components = []) {
  try {
    const channel = await getModLogChannel(guild, config, guildConfig);
    if (!channel) return null;
    const me = guild.members.me;
    if (me && !channel.permissionsFor(me)?.has?.(PermissionFlagsBits.SendMessages)) return null;
    return await channel.send({ embeds: [embed], components });
  } catch (error) {
    logger.warn(`[LUCA AutoMod] Could not send mod log: ${error.message}`);
    return null;
  }
}

const ACTION_EVENT_NAME = {
  warn: 'User Warned',
  timeout: 'Member Timed Out',
  kick: 'Member Kicked',
  ban: 'Member Banned',
};

async function performPunishment({ client, guild, member, user, action, step, reason, guildConfig, config, violationId }) {
  const dryRun = Boolean(config.moderation.dryRun);
  const botReason = `[AutoMod] ${reason}`.slice(0, 480);
  const result = { action, applied: false, dryRun, caseId: null, error: null };
  const targetUser = user || member?.user;

  if (dryRun) {
    result.applied = false;
    result.dryRun = true;
    result.note = 'dry-run';
  } else {
    try {
      switch (action) {
        case 'warn': {
          const { totalCount } = await WarningService.addWarning({
            guildId: guild.id,
            userId: targetUser.id,
            moderatorId: client.user.id,
            reason: botReason,
            timestamp: Date.now(),
          });
          result.applied = true;
          result.warningCount = totalCount;
          break;
        }
        case 'timeout': {
          if (!member) throw new Error('Member is not in the server.');
          if (!guild.members.me?.permissions.has(PermissionFlagsBits.ModerateMembers)) throw new Error('Bot lacks Moderate Members permission.');
          if (!canBotActOn(guild.members.me, member)) throw new Error('Bot role is not above the member role.');
          const minutes = Math.max(1, Number(step.durationMinutes || 60));
          await member.timeout(minutes * 60 * 1000, botReason);
          result.applied = true;
          result.durationMinutes = minutes;
          break;
        }
        case 'kick': {
          if (!member) throw new Error('Member is not in the server.');
          if (!guild.members.me?.permissions.has(PermissionFlagsBits.KickMembers)) throw new Error('Bot lacks Kick Members permission.');
          if (!canBotActOn(guild.members.me, member)) throw new Error('Bot role is not above the member role.');
          await member.kick(botReason);
          result.applied = true;
          break;
        }
        case 'ban': {
          if (!guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) throw new Error('Bot lacks Ban Members permission.');
          if (member && !canBotActOn(guild.members.me, member)) throw new Error('Bot role is not above the member role.');
          if (targetUser.id === guild.ownerId) throw new Error('Cannot ban the server owner.');
          await guild.members.ban(targetUser.id, { reason: botReason, deleteMessageSeconds: 0 });
          result.applied = true;
          break;
        }
        default:
          throw new Error(`Unknown action: ${action}`);
      }
    } catch (error) {
      result.error = error.message;
    }
  }

  const eventName = ACTION_EVENT_NAME[action] || 'AutoMod Flag';
  const caseId = await logModerationAction({
    client,
    guild,
    event: {
      action: eventName,
      target: `${targetUser.tag} (${targetUser.id})`,
      executor: `${client.user.tag} (${client.user.id})`,
      reason: `${dryRun ? '[DRY RUN] ' : ''}${reason}`,
      duration: result.durationMinutes ? `${result.durationMinutes} minutes` : undefined,
      metadata: {
        userId: targetUser.id,
        moderatorId: client.user.id,
        source: 'AutoMod',
        violationId,
        dryRun,
        applied: result.applied,
        error: result.error || undefined,
      },
    },
  }).catch(() => null);
  result.caseId = caseId;
  result.eventName = eventName;

  // Extra readable embed in the mod-log channel (case storage is already done above).
  const embed = createEmbed({
    title: dryRun ? `AutoMod (DRY RUN): ${action}` : `AutoMod: ${action}`,
    description: result.applied
      ? `Action applied to **${targetUser.tag}** (${targetUser.id}).`
      : dryRun
        ? `Dry run only. Nothing was changed for **${targetUser.tag}**.`
        : `Action could **not** be applied: ${result.error}`,
    color: dryRun ? 'info' : result.applied ? 'warning' : 'error',
    fields: [
      { name: 'Reason', value: String(reason).slice(0, 1000), inline: false },
      { name: 'Case', value: caseId ? `#${caseId}` : 'n/a', inline: true },
      ...(result.durationMinutes ? [{ name: 'Duration', value: `${result.durationMinutes} min`, inline: true }] : []),
      ...(result.warningCount ? [{ name: 'Total Warnings', value: String(result.warningCount), inline: true }] : []),
    ],
  });
  await sendModLog(guild, config, guildConfig, embed);

  // DM the member with an appeal button when a real action was applied.
  if (result.applied && targetUser && !dryRun) {
    try {
      const dmEmbed = createEmbed({
        title: `LUCA FX Moderation: ${action}`,
        description: `An automatic moderation action (${action}) was applied to you in **${guild.name}**.\nReason: ${reason}\nIf you believe this is a mistake, you can appeal with /appeal or the button below.`,
        color: 'warning',
      });
      const row = caseId
        ? [new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`luca_appeal:start:${caseId}`)
            .setLabel('Appeal this action')
            .setStyle(ButtonStyle.Secondary),
        )]
        : [];
      await targetUser.send({ embeds: [dmEmbed], components: row });
    } catch {
      // DMs can be closed; ignore.
    }
  }

  return result;
}

async function addPendingBan(client, guildId, { userId, userTag, reason, channelId, messageId }) {
  const pending = await getPending(client, guildId);
  const entry = {
    id: `pb_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    type: 'automod_ban',
    userId,
    userTag,
    reason,
    channelId,
    messageId,
    createdAt: Date.now(),
    status: 'pending',
  };
  pending.push(entry);
  await savePending(client, guildId, pending);

  const guild = client.guilds.cache.get(guildId);
  if (guild) {
    let config = await getLucaConfig(client, guildId);
    const guildConfig = await getGuildConfig(client, guildId);
    const embed = createEmbed({
      title: 'AutoMod: Ban needs moderator confirmation',
      description: `**${userTag}** (<@${userId}>) reached the automatic ban step. Confirm or deny below. Nothing happens unless a moderator confirms.`,
      color: 'warning',
      fields: [
        { name: 'Reason', value: String(reason).slice(0, 1000) },
        { name: 'Pending ID', value: entry.id, inline: true },
      ],
    });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`luca_modconfirm:${entry.id}:approve`).setLabel('Confirm ban').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`luca_modconfirm:${entry.id}:deny`).setLabel('Deny').setStyle(ButtonStyle.Secondary),
    );
    await sendModLog(guild, config, guildConfig, embed, [row]);
  }
  return entry;
}

export async function resolvePendingBan(client, guildId, pendingId, approve, moderator, reason = '') {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { ok: false, error: 'Guild not available.' };
  const config = await getLucaConfig(client, guildId);
  const guildConfig = await getGuildConfig(client, guildId);
  if (!isModeratorMember(moderator, guildConfig, config)) return { ok: false, error: 'You do not have permission to confirm moderation actions.' };
  if (!moderator.permissions.has(PermissionFlagsBits.BanMembers) && !isModeratorMember(moderator, guildConfig, config)) {
    return { ok: false, error: 'You need Ban Members permission.' };
  }

  const pending = await getPending(client, guildId);
  const index = pending.findIndex((item) => item.id === pendingId && item.status === 'pending');
  if (index === -1) return { ok: false, error: 'This pending action no longer exists.' };
  const item = pending[index];

  pending[index] = {
    ...item,
    status: approve ? 'approved' : 'denied',
    resolvedBy: moderator.id,
    resolvedAt: Date.now(),
    resolutionReason: reason || null,
  };
  await savePending(client, guildId, pending);

  if (!approve) {
    const embed = createEmbed({ title: 'AutoMod ban denied', description: `Moderator <@${moderator.id}> denied the automatic ban for **${item.userTag}** (${item.userId}).`, color: 'info' });
    await sendModLog(guild, config, guildConfig, embed);
    return { ok: true, approved: false };
  }

  try {
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) throw new Error('Bot lacks Ban Members permission.');
    await guild.members.ban(item.userId, { reason: `[AutoMod confirmed by ${moderator.tag}] ${item.reason}`.slice(0, 480) });
    const caseId = await logModerationAction({
      client,
      guild,
      event: {
        action: 'Member Banned',
        target: `${item.userTag} (${item.userId})`,
        executor: `${moderator.tag} (${moderator.id})`,
        reason: `Confirmed AutoMod ban: ${item.reason}`,
        metadata: { userId: item.userId, moderatorId: moderator.id, pendingId: item.id, source: 'AutoMod confirmation' },
      },
    }).catch(() => null);
    const embed = createEmbed({ title: 'AutoMod ban confirmed', description: `**${item.userTag}** (${item.userId}) was banned by <@${moderator.id}>. Case #${caseId ?? 'n/a'}.`, color: 'error' });
    await sendModLog(guild, config, guildConfig, embed);
    return { ok: true, approved: true, caseId };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Entry point called from messageCreate. Returns true when the message triggered
 * moderation and should not continue to commands / XP / AI.
 */
export async function handleAutomod(message, client) {
  try {
    if (!message.guild || message.author?.bot || !message.member) return false;
    if (!message.content || message.content.trim().length === 0) return false;

    const config = await getLucaConfig(client, message.guild.id);
    if (!config.moderation?.enabled) return false;

    const guildConfig = await getGuildConfig(client, message.guild.id);
    if (isExempt(message.member, config, guildConfig, message.channel.id)) return false;

    const rules = config.moderation.rules || {};
    const contentFindings = analyzeContent(message.content, rules, {
      userMentions: message.mentions?.users?.size ?? 0,
      roleMentions: message.mentions?.roles?.size ?? 0,
    });
    const floodFindings = analyzeFlood(message.guild.id, message.author.id, message.content, rules);
    let findings = [...contentFindings, ...floodFindings];

    // New / suspicious accounts are flagged, not punished.
    if (rules.newAccounts?.enabled) {
      const ageDays = (Date.now() - message.author.createdTimestamp) / 86400000;
      if (ageDays < Number(rules.newAccounts.minAgeDays || 7) && contentFindings.length > 0) {
        findings = findings.map((f) => ({ ...f, reason: `${f.reason} (account age ${Math.max(0, Math.floor(ageDays))} day(s))` }));
      }
    }

    // Raid mode makes link/invite spam count double.
    const raidActive = Boolean(config.moderation.raid?.active && (!config.moderation.raid.expiresAt || config.moderation.raid.expiresAt > Date.now()));
    if (raidActive) {
      findings = findings.map((f) => (['invite', 'link', 'suspicious_link'].includes(f.type) ? { ...f, severity: 3 } : f));
    }

    if (findings.length === 0) return false;

    const dryRun = Boolean(config.moderation.dryRun);
    const primary = findings[0];
    const allReasons = [...new Set(findings.map((f) => f.reason))].join(' ');
    const shouldDelete = findings.some((f) => f.deleteMessage);

    let deleted = false;
    if (shouldDelete && !dryRun) {
      const me = message.guild.members.me;
      if (me && message.channel.permissionsFor(me)?.has?.(PermissionFlagsBits.ManageMessages)) {
        deleted = await message.delete().then(() => true).catch(() => false);
      }
    }

    // Record violations (one record per message; severity adds extra strikes).
    const now = Date.now();
    const existing = await getViolations(client, message.guild.id, message.author.id);
    const windowMs = Number(config.moderation.strikeWindowHours || 168) * 3600 * 1000;
    const active = existing.filter((v) => now - (v.at || 0) <= windowMs);
    const record = {
      at: now,
      types: findings.map((f) => f.type),
      reason: allReasons.slice(0, 500),
      channelId: message.channel.id,
      messageId: message.id,
      content: String(message.content).slice(0, 300),
      severity: Math.max(...findings.map((f) => f.severity || 1)),
      action: null,
      dryRun,
      deleted,
    };
    active.push(record);
    // High severity adds an extra strike (still deterministic, no AI involved).
    if (record.severity >= 3) {
      active.push({ ...record, duplicateStrike: true, at: now });
    }
    await saveViolations(client, message.guild.id, message.author.id, active);

    // Dry-run records never count as real strikes. Dry run projects what WOULD happen.
    const projected = dryRun ? [...active.filter((v) => v.dryRun !== true), { ...record, dryRun: false }] : active;
    const { step, strikes } = computeEscalation(projected, config.moderation.escalation, config.moderation.strikeWindowHours, now);

    if (step) {
      let action = step.action;
      const needsConfirm = action === 'ban' && step.requireConfirmation !== false;
      if (needsConfirm) {
        record.action = 'ban_pending';
        await saveViolations(client, message.guild.id, message.author.id, active);
        await addPendingBan(client, message.guild.id, {
          userId: message.author.id,
          userTag: message.author.tag,
          reason: allReasons.slice(0, 400),
          channelId: message.channel.id,
          messageId: message.id,
        });
      } else {
        const result = await performPunishment({
          client,
          guild: message.guild,
          member: message.member,
          user: message.author,
          action,
          step,
          reason: `Strike ${strikes}: ${allReasons}`.slice(0, 450),
          guildConfig,
          config,
          violationId: message.id,
        });
        record.action = result.dryRun ? `dryrun:${action}` : result.applied ? action : `failed:${action}`;
        record.caseId = result.caseId || null;
        record.error = result.error || null;
        await saveViolations(client, message.guild.id, message.author.id, active);
      }
    } else {
      record.action = dryRun ? 'dryrun:flag' : 'flag';
      await saveViolations(client, message.guild.id, message.author.id, active);
    }

    logger.info(`[LUCA AutoMod] ${message.author.tag} in ${message.guild.id}: ${findings.map((f) => f.type).join(', ')} -> ${record.action} (strikes ${strikes})`);

    // Optional AI review: only flags, never punishes.
    if (config.moderation.aiReview?.enabled && record.action === 'flag' && !dryRun) {
      queueAiReview({ client, message: { guild: message.guild, content: message.content, authorId: message.author.id, channelId: message.channel.id }, config, guildConfig }).catch(() => {});
    }

    return true;
  } catch (error) {
    logger.error(`[LUCA AutoMod] handleAutomod failed: ${error.message}`);
    return false;
  }
}

async function queueAiReview({ client, message, config, guildConfig }) {
  try {
    const { isGeminiConfigured, geminiJson } = await import('./gemini.js');
    if (!isGeminiConfigured()) return;
    const { data } = await geminiJson({
      lucaConfig: config,
      systemPrompt: 'You are a Discord moderation classifier. Return JSON only: {"harmful": boolean, "confidence": 0-1, "category": string, "explanation": short string}. Judge only clear policy violations: harassment, hate, threats, sexual content involving minors, doxxing, scams. Normal disagreement or mild language is NOT harmful.',
      prompt: `Message to classify:\n"""${String(message.content).slice(0, 1200)}"""`,
      temperature: 0,
      maxOutputTokens: 200,
    });
    const threshold = Number(config.moderation.aiReview?.minConfidence || 0.85);
    if (data?.harmful === true && Number(data.confidence) >= threshold) {
      const embed = createEmbed({
        title: 'AI review flag (no action taken)',
        description: `An AI classifier flagged a message with confidence **${data.confidence}**. Review manually. Nothing was deleted or punished.`,
        color: 'warning',
        fields: [
          { name: 'Category', value: String(data.category || 'unknown').slice(0, 100), inline: true },
          { name: 'Member', value: `<@${message.authorId}>`, inline: true },
          { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
          { name: 'Explanation', value: String(data.explanation || '').slice(0, 800) },
          { name: 'Message', value: String(message.content).slice(0, 800) },
        ],
      });
      await sendModLog(message.guild, config, guildConfig, embed);
    }
  } catch (error) {
    logger.debug(`[LUCA AutoMod] AI review skipped: ${error.message}`);
  }
}

/**
 * Called from guildMemberAdd. Tracks joins, runs raid detection, logs new accounts.
 */
export async function handleMemberJoin(client, member) {
  try {
    const guild = member.guild;
    const config = await getLucaConfig(client, guild.id);
    const now = Date.now();
    await appendJoinLog(client, guild.id, { userId: member.id, at: now, accountCreatedAt: member.user.createdTimestamp });

    const rules = config.moderation?.rules || {};
    const ageDays = (now - member.user.createdTimestamp) / 86400000;

    // Raid detection
    if (rules.raid?.enabled) {
      const joins = (joinHistory.get(guild.id) || []).filter((t) => now - t <= 60000);
      joins.push(now);
      joinHistory.set(guild.id, joins);
      const threshold = Number(rules.raid.joinsPerMinute || 8);
      if (joins.length >= threshold && rules.raid.autoRaidMode !== false) {
        const alreadyActive = config.moderation.raid?.active && (!config.moderation.raid.expiresAt || config.moderation.raid.expiresAt > now);
        if (!alreadyActive) {
          await updateLucaConfig(client, guild.id, {
            moderation: { raid: { active: true, startedAt: now, expiresAt: now + 30 * 60000 } },
          });
          const guildConfig = await getGuildConfig(client, guild.id);
          const embed = createEmbed({
            title: 'Raid mode enabled automatically',
            description: `**${joins.length}** members joined in the last 60 seconds (threshold ${threshold}). Raid mode is active for 30 minutes. Link and invite spam now counts as high severity and bans need moderator confirmation.`,
            color: 'error',
          });
          await sendModLog(guild, config, guildConfig, embed);
        }
        if (ageDays < Number(rules.raid.minimumAccountAgeDays || 7)) {
          const guildConfig = await getGuildConfig(client, guild.id);
          const embed = createEmbed({
            title: 'Raid watch: new account joined',
            description: `<@${member.id}> (${member.user.tag}) joined during a join burst. Account age: ${Math.max(0, Math.floor(ageDays))} day(s). Flagged for review. No action taken.`,
            color: 'warning',
          });
          await sendModLog(guild, config, guildConfig, embed);
        }
      }
    }

    // New account flag (informational only)
    if (rules.newAccounts?.enabled && ageDays < Number(rules.newAccounts.minAgeDays || 7)) {
      const guildConfig = await getGuildConfig(client, guild.id);
      const embed = createEmbed({
        title: 'New account joined',
        description: `<@${member.id}> (${member.user.tag}) has an account age of ${Math.max(0, Math.floor(ageDays * 10) / 10)} day(s). This is a flag only.`,
        color: 'info',
      });
      await sendModLog(guild, config, guildConfig, embed);
    }

    // Auto role (only when bot role is high enough)
    const autoRoleId = config.autoRoleId || config.welcome?.autoRoleId || config.roles?.member || null;
    if (autoRoleId) {
      const role = guild.roles.cache.get(autoRoleId);
      const me = guild.members.me;
      if (role && me && role.position < me.roles.highest.position && !role.managed) {
        await member.roles.add(role, 'LUCA FX automatic member role').catch(() => {});
      }
    }
  } catch (error) {
    logger.warn(`[LUCA AutoMod] handleMemberJoin failed: ${error.message}`);
  }
}

export async function setLockdown(client, guild, enabled, { lockChannels = false, actorId = null } = {}) {
  const config = await getLucaConfig(client, guild.id);
  const guildConfig = await getGuildConfig(client, guild.id);
  const state = config.moderation.lockdown || {};
  const previous = { ...(state.previousOverwrites || {}) };
  const lockedChannelIds = [];

  if (enabled) {
    if (lockChannels) {
      const everyone = guild.roles.everyone;
      const me = guild.members.me;
      for (const channel of guild.channels.cache.values()) {
        if (channel.type !== 0 && channel.type !== 5) continue; // text / announcement only
        if (me && !channel.permissionsFor(me)?.has?.(PermissionFlagsBits.ManageChannels)) continue;
        try {
          const overwrite = channel.permissionOverwrites.cache.get(everyone.id);
          previous[channel.id] = overwrite
            ? { allow: overwrite.allow.bitfield.toString(), deny: overwrite.deny.bitfield.toString() }
            : { allow: '0', deny: '0', none: true };
          await channel.permissionOverwrites.edit(everyone, { SendMessages: false }, { reason: `Lockdown by ${actorId || 'LUCA FX'}` });
          lockedChannelIds.push(channel.id);
        } catch (error) {
          logger.warn(`[LUCA] Lockdown could not lock ${channel.id}: ${error.message}`);
        }
      }
    }
    await updateLucaConfig(client, guild.id, {
      moderation: { lockdown: { active: true, startedAt: Date.now(), startedBy: actorId, lockedChannelIds, previousOverwrites: previous } },
    });
  } else {
    const previouslyLocked = state.lockedChannelIds || [];
    for (const channelId of previouslyLocked) {
      const channel = guild.channels.cache.get(channelId);
      if (!channel) continue;
      const me = guild.members.me;
      if (me && !channel.permissionsFor(me)?.has?.(PermissionFlagsBits.ManageChannels)) continue;
      const prev = previous[channelId];
      try {
        const edit = { SendMessages: null };
        if (prev && !prev.none) {
          edit.SendMessages = (BigInt(prev.allow) & PermissionFlagsBits.SendMessages) !== 0n
            ? true
            : (BigInt(prev.deny) & PermissionFlagsBits.SendMessages) !== 0n
              ? false
              : null;
        }
        await channel.permissionOverwrites.edit(guild.roles.everyone, edit, { reason: `Lockdown lifted by ${actorId || 'LUCA FX'}` });
      } catch (error) {
        logger.warn(`[LUCA] Lockdown could not restore ${channelId}: ${error.message}`);
      }
    }
    await updateLucaConfig(client, guild.id, {
      moderation: { lockdown: { active: false, startedAt: null, startedBy: null, lockedChannelIds: [], previousOverwrites: {} } },
    });
  }

  const embed = createEmbed({
    title: enabled ? 'Lockdown enabled' : 'Lockdown disabled',
    description: enabled
      ? `Emergency lockdown is active. ${lockChannels ? `${lockedChannelIds.length} text channel(s) were locked for @everyone.` : 'No channels were locked (state only).'}`
      : 'Emergency lockdown is off. Any locked channel permissions were restored.',
    color: enabled ? 'error' : 'success',
  });
  await sendModLog(guild, config, guildConfig, embed);
  return { lockedChannelIds };
}

export async function setRaidMode(client, guild, enabled) {
  const config = await getLucaConfig(client, guild.id);
  const guildConfig = await getGuildConfig(client, guild.id);
  const now = Date.now();
  await updateLucaConfig(client, guild.id, {
    moderation: { raid: { active: Boolean(enabled), startedAt: enabled ? now : null, expiresAt: enabled ? now + 30 * 60000 : null } },
  });
  const embed = createEmbed({
    title: enabled ? 'Raid mode enabled' : 'Raid mode disabled',
    description: enabled ? 'Raid mode is active for 30 minutes. Link and invite spam is treated as high severity.' : 'Raid mode is off.',
    color: enabled ? 'error' : 'success',
  });
  await sendModLog(guild, config, guildConfig, embed);
}

export async function submitAppeal(client, guild, user, reason, caseId = null) {
  const appeals = await getAppeals(client, guild.id);
  const existing = appeals.find((a) => a.userId === user.id && a.status === 'pending' && Date.now() - a.createdAt < 24 * 3600 * 1000);
  if (existing) return { duplicate: true, appeal: existing };
  const appeal = {
    id: `ap_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    userId: user.id,
    userTag: user.tag,
    caseId: caseId ? String(caseId).replace(/[^\w-]/g, '') : null,
    reason: String(reason).slice(0, 1500),
    status: 'pending',
    createdAt: Date.now(),
  };
  appeals.push(appeal);
  await saveAppeals(client, guild.id, appeals);

  const config = await getLucaConfig(client, guild.id);
  const guildConfig = await getGuildConfig(client, guild.id);
  const embed = createEmbed({
    title: 'New moderation appeal',
    description: `<@${user.id}> (${user.tag}) submitted an appeal.`,
    color: 'info',
    fields: [
      { name: 'Case', value: appeal.caseId ? `#${appeal.caseId}` : 'Not specified', inline: true },
      { name: 'Appeal ID', value: appeal.id, inline: true },
      { name: 'Reason', value: appeal.reason },
      { name: 'Next step', value: 'Staff can resolve it with /modlogs appeal action:resolve.' },
    ],
  });
  const channelId = config.moderation.appealChannelId || config.moderation.logChannelId || guildConfig?.logging?.channels?.audit;
  const channel = channelId ? guild.channels.cache.get(String(channelId)) : null;
  if (channel) await channel.send({ embeds: [embed] }).catch(() => {});
  return { duplicate: false, appeal };
}

export async function resolveAppeal(client, guild, appealId, status, moderator, note = '') {
  const appeals = await getAppeals(client, guild.id);
  const index = appeals.findIndex((a) => a.id === appealId);
  if (index === -1) return { ok: false, error: 'Appeal not found.' };
  if (appeals[index].status !== 'pending') return { ok: false, error: 'This appeal is already resolved.' };
  appeals[index] = { ...appeals[index], status, resolvedBy: moderator.id, resolvedAt: Date.now(), resolutionNote: note || null };
  await saveAppeals(client, guild.id, appeals);
  try {
    const user = await client.users.fetch(appeals[index].userId);
    await user.send({
      embeds: [createEmbed({
        title: `Appeal ${status}`,
        description: `Your appeal in **${guild.name}** was **${status}**.${note ? `\nStaff note: ${note}` : ''}`,
        color: status === 'approved' ? 'success' : 'error',
      })],
    });
  } catch { /* DMs closed */ }
  return { ok: true, appeal: appeals[index] };
}

export async function getRecentViolationsForUser(client, guildId, userId) {
  const violations = await getViolations(client, guildId, userId);
  const windowMs = 168 * 3600 * 1000;
  return violations.filter((v) => Date.now() - v.at <= windowMs);
}

export async function explainWarning(client, guildId, userId) {
  const violations = await getViolations(client, guildId, userId);
  const cases = await getModerationCases(guildId, { userId, limit: 10 }).catch(() => []);
  return { violations, cases };
}
