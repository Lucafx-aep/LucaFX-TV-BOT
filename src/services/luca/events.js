// Community events, watch parties and streams (persisted per guild).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { getEvents, saveEvents } from './store.js';
import { createEmbed } from '../../utils/embeds.js';

export const EVENT_TYPES = {
  event: { label: 'Community Event', emoji: '🎪' },
  watch_party: { label: 'Watch Party', emoji: '🎉' },
  stream: { label: 'Stream', emoji: '🔴' },
  contest: { label: 'Contest', emoji: '🏆' },
  tournament: { label: 'Tournament', emoji: '⚔️' },
};

export function parseEventTime(input) {
  if (!input) return null;
  const raw = String(input).trim();
  // Accept ISO strings and "YYYY-MM-DD HH:MM" in UTC.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(raw) ? `${raw.replace(' ', 'T')}:00Z` : raw;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getTime() < Date.now() - 5 * 60 * 1000) return null;
  return date;
}

export async function createEvent(client, guildId, { title, description = '', type = 'event', startAt, channelId = null, createdBy, durationMinutes = 60, reminderMinutes = [60, 10] }) {
  const events = await getEvents(client, guildId);
  const event = {
    id: `ev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: String(title).slice(0, 120),
    description: String(description || '').slice(0, 1000),
    type: EVENT_TYPES[type] ? type : 'event',
    startAt: new Date(startAt).toISOString(),
    endsAt: new Date(new Date(startAt).getTime() + Math.max(5, durationMinutes) * 60000).toISOString(),
    channelId: channelId || null,
    createdBy: createdBy || null,
    participants: [],
    remindersSent: [],
    reminderMinutes: Array.isArray(reminderMinutes) ? reminderMinutes : [60, 10],
    announced: false,
    createdAt: new Date().toISOString(),
  };
  events.push(event);
  await saveEvents(client, guildId, events.slice(-100));
  return event;
}

export async function updateEvent(client, guildId, eventId, patch) {
  const events = await getEvents(client, guildId);
  const index = events.findIndex((e) => e.id === eventId);
  if (index === -1) return null;
  events[index] = { ...events[index], ...patch };
  await saveEvents(client, guildId, events);
  return events[index];
}

export async function deleteEvent(client, guildId, eventId) {
  const events = await getEvents(client, guildId);
  const next = events.filter((e) => e.id !== eventId);
  await saveEvents(client, guildId, next);
  return next.length !== events.length;
}

export async function getUpcomingEvents(client, guildId, now = Date.now()) {
  const events = await getEvents(client, guildId);
  return events
    .filter((e) => new Date(e.startAt).getTime() + 60 * 60000 > now)
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
}

export function formatEventTime(iso, timezone = 'Africa/Addis_Ababa') {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZoneName: 'short',
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toUTCString();
  }
}

export function buildEventEmbed(event, { timezone = 'Africa/Addis_Ababa', reminder = false } = {}) {
  const typeInfo = EVENT_TYPES[event.type] || EVENT_TYPES.event;
  const starts = new Date(event.startAt).getTime();
  const unix = Math.floor(starts / 1000);
  const fields = [
    { name: 'When', value: `${formatEventTime(event.startAt, timezone)}\n<t:${unix}:R>`, inline: false },
  ];
  if (event.channelId) fields.push({ name: 'Where', value: `<#${event.channelId}>`, inline: true });
  if (event.description) fields.push({ name: 'Details', value: event.description, inline: false });
  if (Array.isArray(event.participants) && event.participants.length > 0) {
    fields.push({ name: 'Registered', value: `${event.participants.length} member(s)`, inline: true });
  }

  return createEmbed({
    title: `${reminder ? 'Reminder' : typeInfo.label}: ${event.title}`,
    description: reminder ? `Starts <t:${unix}:R>.` : `${typeInfo.label} in ${LUCA_SERVER_NAME()}.`,
    color: event.type === 'stream' ? 'error' : event.type === 'watch_party' ? 'fuchsia' : 'info',
    fields,
  });
}

function LUCA_SERVER_NAME() {
  return 'LUCA FX';
}

export function buildEventButtons(event) {
  const rows = [];
  if (event.type === 'watch_party' || event.type === 'stream' || event.type === 'event') {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`luca_wp:join:${event.id}`)
        .setLabel(event.type === 'watch_party' ? 'Join Watch Party' : 'Count Me In')
        .setEmoji('✅')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`luca_wp:leave:${event.id}`)
        .setLabel('Leave')
        .setEmoji('➖')
        .setStyle(ButtonStyle.Secondary),
    ));
  }
  return rows;
}
