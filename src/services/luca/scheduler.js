// Persistent scheduler for LUCA FX automation, event reminders and go-live checks.

import crypto from 'crypto';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getFromDb, setInDb } from '../../utils/database.js';
import { FEATURE_DEFINITIONS, getFeatureLabel } from '../../config/luca.js';
import { isModeratorMember } from './permissions.js';
import { getGuildConfig } from '../config/guildConfig.js';
import {
  lucaKey, getLucaConfig, updateLucaConfig, getHistory, appendHistory,
  getJobState, saveJobState, getPending, savePending, getEvents, saveEvents,
} from './store.js';
import { resolveFeatureChannel } from './channels.js';

function resolveChannelByKey(guild, config, channelKey) {
  const id = config?.channels?.[channelKey];
  return id ? guild.channels.cache.get(String(id)) || null : null;
}
import { generateFeatureContent, serializePayload, featureScheduleText } from './engagement.js';
import { getUpcomingEvents, buildEventEmbed, buildEventButtons, formatEventTime } from './events.js';

const instanceId = crypto.randomUUID();
const TICK_INTERVAL_MS = 60 * 1000;
const LEASE_MS = 90 * 1000;
let timer = null;
let ticking = false;
let lastTick = null;
let lastTickSummary = null;

export function getLocalParts(date, timeZone = 'Africa/Addis_Ababa') {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
      hourCycle: 'h23',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
      hourCycle: 'h23',
    });
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  return {
    year, month, day, hour, minute,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: weekdayMap[parts.weekday] ?? 0,
    minutesOfDay: hour * 60 + minute,
    dayIndex: Math.floor(Date.UTC(year, month - 1, day) / 86400000),
  };
}

export function parseHHMM(value) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]), minutes: Number(match[1]) * 60 + Number(match[2]) };
}

export function isValidTimeZone(timeZone) {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isWithinQuietHours(quietHours, minutesOfDay) {
  if (!quietHours?.start || !quietHours?.end) return false;
  const start = parseHHMM(quietHours.start);
  const end = parseHHMM(quietHours.end);
  if (!start || !end || start.minutes === end.minutes) return false;
  if (start.minutes < end.minutes) {
    return minutesOfDay >= start.minutes && minutesOfDay < end.minutes;
  }
  return minutesOfDay >= start.minutes || minutesOfDay < end.minutes;
}

/**
 * Decide whether a feature is due at `now`.
 * Returns { due: true, slotKey } | { missed: true, slotKey } | null.
 */
export function computeDueSlot(feature, now, timezone, jobState = {}, catchUpMinutes = 180) {
  if (!feature?.enabled) return null;
  const time = parseHHMM(feature.time);
  if (!time) return null;

  const tz = feature.timezone || timezone || 'Africa/Addis_Ababa';
  const local = getLocalParts(new Date(now), tz);
  const diff = local.minutesOfDay - time.minutes;

  let scheduleMatch = false;
  let slotKey = local.dateKey;
  if (feature.frequency === 'weekly') {
    const days = Array.isArray(feature.daysOfWeek) && feature.daysOfWeek.length > 0 ? feature.daysOfWeek.map(Number) : [1];
    scheduleMatch = days.includes(local.weekday);
    slotKey = `${local.dateKey}-w${local.weekday}`;
  } else if (feature.frequency === 'interval') {
    const intervalDays = Math.max(1, Number(feature.intervalDays || 1));
    scheduleMatch = local.dayIndex % intervalDays === 0;
    slotKey = `${local.dateKey}-i${intervalDays}`;
  } else {
    scheduleMatch = true;
    slotKey = local.dateKey;
  }

  if (!scheduleMatch || diff < 0) return null;
  if (jobState.slot === slotKey && jobState.status !== 'pending_approval') return null;
  if (jobState.slot === slotKey && jobState.status === 'pending_approval') return null;

  if (diff > catchUpMinutes) {
    return { missed: true, slotKey };
  }
  return { due: true, slotKey };
}

async function acquireLease(now) {
  try {
    const lease = await getFromDb(lucaKey.schedulerLease, null);
    if (lease && lease.instanceId !== instanceId && lease.expiresAt > now) {
      return false;
    }
    await setInDb(lucaKey.schedulerLease, { instanceId, expiresAt: now + LEASE_MS }, Math.ceil(LEASE_MS / 1000));
    return true;
  } catch (error) {
    logger.debug(`[LUCA Scheduler] Lease check failed (continuing): ${error.message}`);
    return true;
  }
}

function countRecentPosts(history, now, windowMs = 3600 * 1000) {
  return (history || []).filter((entry) => entry.posted && now - (entry.at || 0) <= windowMs).length;
}

async function sendApprovalRequest(client, guild, config, guildConfig, { pendingId, featureKey, channel, payload, dedupeKey, slotKey }) {
  const id = pendingId || `pp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const pending = await getPending(client, guild.id);
  pending.push({
    id,
    type: 'feature_post',
    status: 'pending',
    featureKey,
    channelId: channel.id,
    payload: serializePayload(payload),
    dedupeKey,
    slotKey,
    createdAt: Date.now(),
    createdBy: 'scheduler',
  });
  await savePending(client, guild.id, pending);

  const staffChannelId = config.moderation?.logChannelId || guildConfig?.logging?.channels?.audit || null;
  const staffChannel = staffChannelId ? guild.channels.cache.get(String(staffChannelId)) : null;
  if (!staffChannel) {
    logger.warn(`[LUCA Scheduler] Approval needed for ${featureKey} in ${guild.id}, but no staff/log channel is configured.`);
    return { id, notified: false };
  }

  const preview = payload.embeds?.[0] ? (typeof payload.embeds[0].toJSON === 'function' ? payload.embeds[0].toJSON() : payload.embeds[0]) : null;
  const embed = createEmbed({
    title: 'Scheduled post waiting for approval',
    description: `**${getFeatureLabel(featureKey)}** is ready for <#${channel.id}>. Approve to publish or deny to skip this slot.`,
    color: 'info',
    fields: [
      { name: 'Preview', value: String(preview?.description || preview?.title || '(embed)').slice(0, 900) },
      { name: 'Pending ID', value: id, inline: true },
      { name: 'Slot', value: slotKey, inline: true },
    ],
  });
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js');
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`luca_approve:${id}:approve`).setLabel('Approve & post').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`luca_approve:${id}:deny`).setLabel('Skip').setStyle(ButtonStyle.Secondary),
  );
  await staffChannel.send({ embeds: [embed], components: [row] }).catch(() => {});
  return { id, notified: true };
}

export async function createPendingPost(client, guild, { featureKey, channelId, payload, dedupeKey }) {
  const staffChannelId = featureKey ? null : null;
  const id = `pp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const pending = await getPending(client, guild.id);
  pending.push({
    id, type: 'feature_post', status: 'pending', featureKey, channelId,
    payload: serializePayload(payload), dedupeKey, createdAt: Date.now(), createdBy: 'command',
  });
  await savePending(client, guild.id, pending);
  return { id, staffChannelId };
}

export async function resolvePendingPost(client, guildId, pendingId, approve, moderator) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { ok: false, error: 'Server not available.' };
  const config = await getLucaConfig(client, guildId);
  const guildConfig = await getGuildConfig(client, guildId);
  if (!isModeratorMember(moderator, guildConfig, config)) {
    return { ok: false, error: 'Only staff or moderators can approve scheduled posts.' };
  }
  const pending = await getPending(client, guildId);
  const index = pending.findIndex((item) => item.id === pendingId && item.type === 'feature_post');
  if (index === -1) return { ok: false, error: 'This pending post no longer exists.' };
  const item = pending[index];
  if (item.status !== 'pending') return { ok: false, error: `This post was already ${item.status}.` };
  if (Date.now() - item.createdAt > 24 * 3600 * 1000) return { ok: false, error: 'This pending post expired.' };

  pending[index] = { ...item, status: approve ? 'approved' : 'denied', resolvedBy: moderator.id, resolvedAt: Date.now() };
  await savePending(client, guildId, pending);

  if (!approve) {
    return { ok: true, approved: false, featureKey: item.featureKey };
  }

  const channel = guild.channels.cache.get(item.channelId);
  if (!channel) return { ok: false, error: 'The destination channel no longer exists.' };

  try {
    const message = await channel.send(item.payload);
    await appendHistory(client, guildId, {
      feature: item.featureKey || 'manual',
      dedupeKey: item.dedupeKey || `manual:${message.id}`,
      slotKey: item.slotKey || null,
      channelId: channel.id,
      messageId: message.id,
      posted: true,
      approvedBy: moderator.id,
    });
    return { ok: true, approved: true, featureKey: item.featureKey, channelId: channel.id };
  } catch (error) {
    return { ok: false, error: `Could not post: ${error.message}` };
  }
}

async function processEventReminders(client, guild, config) {
  const now = Date.now();
  const events = await getEvents(client, guild.id);
  if (events.length === 0) return;
  let changed = false;

  for (const event of events) {
    const start = new Date(event.startAt).getTime();
    const end = new Date(event.endsAt || start + 3600000).getTime();
    if (now > end + 30 * 60000) continue;
    const remindersSent = Array.isArray(event.remindersSent) ? [...event.remindersSent] : [];
    const reminderMinutes = Array.isArray(event.reminderMinutes) ? event.reminderMinutes : [60, 10];

    const defaultChannelKey = event.type === 'watch_party' ? 'watch-party-general' : event.type === 'stream' ? 'streaming-schedule' : 'event-announcements';
    const channelId = event.channelId
      || resolveChannelByKey(guild, config, defaultChannelKey)?.id
      || resolveFeatureChannel(guild, config, 'event_announcement', 'event-announcements')?.id;
    const channel = channelId ? guild.channels.cache.get(channelId) : null;

    for (const minutes of reminderMinutes) {
      const triggerAt = start - Number(minutes) * 60000;
      if (now >= triggerAt && now < start && !remindersSent.includes(minutes)) {
        if (channel) {
          await channel.send({ embeds: [buildEventEmbed(event, { timezone: config.timezone, reminder: true })], components: buildEventButtons(event) }).catch(() => {});
        }
        remindersSent.push(minutes);
        changed = true;
      }
    }

    if (now >= start && now < start + 45 * 60000 && !event.startedNotice) {
      if (channel) {
        await channel.send({ embeds: [buildEventEmbed(event, { timezone: config.timezone, reminder: false })], components: buildEventButtons(event) }).catch(() => {});
      }
      event.startedNotice = true;
      changed = true;
    }

    event.remindersSent = remindersSent;
  }

  if (changed) {
    await saveEvents(client, guild.id, events);
  }
}

async function checkTwitchLive(client, guild, config, jobState) {
  const twitch = config.goLive?.platforms?.twitch;
  if (!config.goLive?.enabled || !twitch?.enabled) return false;
  const creators = (twitch.creators || []).map((c) => String(c).trim().toLowerCase()).filter(Boolean);
  if (creators.length === 0) return false;
  const clientId = process.env.TWITCH_CLIENT_ID;
  const clientSecret = process.env.TWITCH_CLIENT_SECRET;
  if (!clientId || !clientSecret) return false;

  const now = Date.now();
  const meta = jobState.__meta || {};
  if (meta.twitchNextCheck && meta.twitchNextCheck > now) return false;

  try {
    const tokenResponse = await fetch(`https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}&grant_type=client_credentials`, { method: 'POST' });
    if (!tokenResponse.ok) throw new Error(`token ${tokenResponse.status}`);
    const tokenData = await tokenResponse.json();
    const query = creators.map((login) => `user_login=${encodeURIComponent(login)}`).join('&');
    const streamsResponse = await fetch(`https://api.twitch.tv/helix/streams?${query}`, {
      headers: { 'Client-Id': clientId, Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!streamsResponse.ok) throw new Error(`streams ${streamsResponse.status}`);
    const streams = await streamsResponse.json();
    const channel = resolveFeatureChannel(guild, config, 'streaming_schedule', 'go-live-notifications') || resolveChannelByKey(guild, config, 'go-live-notifications');
    const history = await getHistory(client, guild.id);

    for (const stream of streams.data || []) {
      if (stream.type !== 'live') continue;
      const dedupeKey = `golive:twitch:${stream.id}`;
      if (history.some((entry) => entry.feature === 'go_live' && entry.dedupeKey === dedupeKey)) continue;
      if (channel) {
        const embed = createEmbed({
          title: `${stream.user_name} is live on Twitch`,
          description: String(stream.title || 'Streaming now').slice(0, 1000),
          color: 'error',
          url: `https://twitch.tv/${stream.user_login}`,
          fields: [
            { name: 'Game', value: String(stream.game_name || 'Not specified').slice(0, 200), inline: true },
            { name: 'Watch', value: `[Open Twitch](https://twitch.tv/${stream.user_login})`, inline: true },
          ],
          image: String(stream.thumbnail_url || '').replace('{width}', '640').replace('{height}', '360') || null,
        });
        await channel.send({ embeds: [embed] }).catch(() => {});
      }
      await appendHistory(client, guild.id, { feature: 'go_live', dedupeKey, channelId: channel?.id || null, posted: Boolean(channel) });
    }
    jobState.__meta = { ...meta, twitchNextCheck: now + 5 * 60000 };
    return true;
  } catch (error) {
    logger.debug(`[LUCA] Twitch live check failed: ${error.message}`);
    jobState.__meta = { ...meta, twitchNextCheck: now + 5 * 60000 };
    return true;
  }
}

export async function processGuildScheduler(client, guild, now = Date.now()) {
  const summary = { posted: 0, pending: 0, skipped: 0, missed: 0, errors: 0 };
  const config = await getLucaConfig(client, guild.id);
  if (!config.scheduler?.enabled) return summary;

  // Expire raid mode automatically.
  if (config.moderation?.raid?.active && config.moderation.raid.expiresAt && config.moderation.raid.expiresAt <= now) {
    await updateLucaConfig(client, guild.id, { moderation: { raid: { active: false, startedAt: null, expiresAt: null } } });
    config.moderation.raid = { active: false, startedAt: null, expiresAt: null };
    logger.info(`[LUCA] Raid mode expired in guild ${guild.id}`);
  }

  let history = await getHistory(client, guild.id);
  const jobState = await getJobState(client, guild.id);
  let jobStateChanged = false;

  // Global rate limit per hour.
  const maxPerHour = Number(config.scheduler?.maxPostsPerHour || 6);
  const recentPosts = countRecentPosts(history, now);
  let budget = Math.max(0, maxPerHour - recentPosts);
  const dryRunNow = Boolean(config.moderation?.dryRun) || process.env.LUCA_DRY_RUN === 'true';

  for (const featureKey of Object.keys(FEATURE_DEFINITIONS)) {
    const feature = config.features?.[featureKey];
    if (!feature) continue;
    const timezone = config.timezone;
    // A slot handled while dry-run was ON must still be available once dry-run is OFF.
    let slotState = jobState[featureKey] || {};
    if (!dryRunNow && slotState.status === 'dry_run') slotState = {};
    const due = computeDueSlot(feature, now, timezone, slotState, Number(feature.catchUpMinutes ?? 180));
    if (!due) continue;

    if (due.missed) {
      jobState[featureKey] = { slot: due.slotKey, status: 'missed', at: now };
      jobStateChanged = true;
      summary.missed += 1;
      continue;
    }

    const tz = feature.timezone || timezone;
    const local = getLocalParts(new Date(now), tz);
    const quiet = feature.quietHours && (feature.quietHours.start || feature.quietHours.end)
      ? feature.quietHours
      : config.scheduler?.quietHoursGlobal;
    if (isWithinQuietHours(quiet, local.minutesOfDay)) {
      continue; // try again next tick; becomes "missed" after catch-up window
    }

    if (budget <= 0) {
      continue; // hourly post budget reached; retry next tick
    }

    const channel = resolveFeatureChannel(guild, config, featureKey);
    if (!channel) {
      jobState[featureKey] = { slot: due.slotKey, status: 'no_channel', at: now };
      jobStateChanged = true;
      summary.skipped += 1;
      continue;
    }

    const content = await generateFeatureContent({ client, guild, config, featureKey, slotKey: due.slotKey, history, feature });
    if (!content) {
      jobState[featureKey] = { slot: due.slotKey, status: 'no_content', at: now };
      jobStateChanged = true;
      summary.skipped += 1;
      continue;
    }

    if (history.some((entry) => entry.feature === featureKey && entry.dedupeKey === content.dedupeKey && entry.posted !== false)) {
      jobState[featureKey] = { slot: due.slotKey, status: 'duplicate_prevented', at: now };
      jobStateChanged = true;
      summary.skipped += 1;
      continue;
    }

    const dryRun = dryRunNow;
    if (dryRun) {
      jobState[featureKey] = { slot: due.slotKey, status: 'dry_run', at: now };
      jobStateChanged = true;
      summary.skipped += 1;
      logger.info(`[LUCA Scheduler] DRY RUN would post ${featureKey} to #${channel.name} in ${guild.name}: ${content.summary}`);
      continue;
    }

    if (feature.requireApproval) {
      const guildConfig = await getGuildConfig(client, guild.id);
      const req = await sendApprovalRequest(client, guild, config, guildConfig, {
        featureKey, channel, payload: content.payload, dedupeKey: content.dedupeKey, slotKey: due.slotKey,
      });
      jobState[featureKey] = { slot: due.slotKey, status: 'pending_approval', pendingId: req.id, at: now };
      jobStateChanged = true;
      budget -= 1;
      summary.pending += 1;
      continue;
    }

    try {
      const message = await channel.send(content.payload);
      history = await appendHistory(client, guild.id, {
        feature: featureKey,
        dedupeKey: content.dedupeKey,
        slotKey: due.slotKey,
        channelId: channel.id,
        messageId: message.id,
        posted: true,
        summary: content.summary,
        at: now,
      });
      jobState[featureKey] = { slot: due.slotKey, status: 'posted', channelId: channel.id, messageId: message.id, at: now };
      jobStateChanged = true;
      budget -= 1;
      summary.posted += 1;
      logger.info(`[LUCA Scheduler] Posted ${featureKey} to #${channel.name} in ${guild.name}`);
    } catch (error) {
      summary.errors += 1;
      logger.error(`[LUCA Scheduler] Failed to post ${featureKey} in ${guild.id}: ${error.message}`);
      // Do not mark the slot so it can retry within the catch-up window.
    }
  }

  try {
    const twitchChanged = await checkTwitchLive(client, guild, config, jobState);
    if (twitchChanged) jobStateChanged = true;
  } catch (error) {
    logger.debug(`[LUCA Scheduler] Twitch check error: ${error.message}`);
  }

  await processEventReminders(client, guild, config).catch((error) => logger.debug(`[LUCA Scheduler] Reminder error: ${error.message}`));

  if (jobStateChanged) await saveJobState(client, guild.id, jobState);
  return summary;
}

export async function runSchedulerTick(client, { now = Date.now(), force = false } = {}) {
  if (ticking) return { skipped: 'busy' };
  if (!client) return { skipped: 'no_client' };
  const ready = typeof client.isReady === 'function' ? client.isReady() : true;
  if (!ready && !force) return { skipped: 'not_ready' };
  if (process.env.LUCA_DRY_RUN === 'true' && !force) {
    // In dry-run smoke mode there is no Discord connection; still run in-memory checks.
  }

  ticking = true;
  try {
    const leaseOk = await acquireLease(now);
    if (!leaseOk) return { skipped: 'lease' };

    const total = { posted: 0, pending: 0, skipped: 0, missed: 0, errors: 0, guilds: 0 };
    const guilds = client.guilds?.cache ? [...client.guilds.cache.values()] : [];
    for (const guild of guilds) {
      try {
        const summary = await processGuildScheduler(client, guild, now);
        total.guilds += 1;
        for (const key of ['posted', 'pending', 'skipped', 'missed', 'errors']) total[key] += summary[key];
      } catch (error) {
        total.errors += 1;
        logger.error(`[LUCA Scheduler] Guild ${guild.id} failed: ${error.message}`);
      }
    }
    lastTick = now;
    lastTickSummary = total;
    return total;
  } finally {
    ticking = false;
  }
}

export function startLucaScheduler(client) {
  if (timer) return;
  timer = setInterval(() => {
    runSchedulerTick(client).catch((error) => logger.error(`[LUCA Scheduler] Tick error: ${error.message}`));
  }, TICK_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  setTimeout(() => {
    runSchedulerTick(client).catch((error) => logger.error(`[LUCA Scheduler] Startup tick error: ${error.message}`));
  }, 8000).unref?.();
  logger.info('[LUCA Scheduler] Started (tick every 60s)');
}

export function stopLucaScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
    logger.info('[LUCA Scheduler] Stopped');
  }
}

export function getSchedulerStatus() {
  return {
    running: Boolean(timer),
    lastTick,
    lastTickSummary,
    instanceId: instanceId.slice(0, 8),
  };
}

export { featureScheduleText, formatEventTime, getUpcomingEvents };
