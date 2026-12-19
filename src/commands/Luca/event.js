import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig } from '../../services/luca/store.js';
import { resolveChannel, isTextChannel } from '../../services/luca/channels.js';
import { getUpcomingEvents, createEvent, deleteEvent, updateEvent, parseEventTime, buildEventEmbed, buildEventButtons, formatEventTime, EVENT_TYPES } from '../../services/luca/events.js';
import { EPHEMERAL, denyIfNotAdmin } from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('event')
    .setDescription('Create and manage LUCA FX events, watch parties and streams')
    .addSubcommand((sub) => sub.setName('create')
      .setDescription('Create an event and announce it (admin only)')
      .addStringOption((o) => o.setName('title').setDescription('Event title').setRequired(true).setMaxLength(120))
      .addStringOption((o) => o.setName('start').setDescription('Start time: YYYY-MM-DD HH:MM (UTC) or ISO with timezone').setRequired(true).setMaxLength(40))
      .addStringOption((o) => o.setName('description').setDescription('Details for members').setMaxLength(900))
      .addStringOption((o) => o.setName('type').setDescription('Event type (default: event)').addChoices(
        { name: 'Community Event', value: 'event' }, { name: 'Watch Party', value: 'watch_party' }, { name: 'Stream', value: 'stream' },
        { name: 'Contest', value: 'contest' }, { name: 'Tournament', value: 'tournament' },
      ))
      .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (default: mapped event channel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addIntegerOption((o) => o.setName('duration_minutes').setDescription('Duration in minutes (default 60)').setMinValue(5).setMaxValue(1440)))
    .addSubcommand((sub) => sub.setName('list').setDescription('List upcoming events and watch parties'))
    .addSubcommand((sub) => sub.setName('cancel')
      .setDescription('Cancel an event (admin only)')
      .addStringOption((o) => o.setName('id').setDescription('Event ID from /event list').setRequired(true)))
    .addSubcommand((sub) => sub.setName('remind')
      .setDescription('Post a reminder for an event now (staff)')
      .addStringOption((o) => o.setName('id').setDescription('Event ID from /event list').setRequired(true)))
    .addSubcommand((sub) => sub.setName('participants')
      .setDescription('Show registered members for an event (staff)')
      .addStringOption((o) => o.setName('id').setDescription('Event ID from /event list').setRequired(true))),

  category: 'Luca',

  async execute(interaction, config, client) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const needsAdmin = sub === 'create' || sub === 'cancel';
    if (needsAdmin) {
      if (await denyIfNotAdmin(interaction)) return;
    } else if (!interaction.memberPermissions?.has?.(PermissionFlagsBits.ModerateMembers)) {
      await interaction.reply({ embeds: [createEmbed({ title: 'Permission needed', description: 'You need moderator permissions for this command.', color: 'error' })], ...EPHEMERAL }).catch(() => {});
      return;
    }
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;

    try {
      const lucaConfig = await getLucaConfig(client, guild.id);

      if (sub === 'create') {
        const startAt = parseEventTime(interaction.options.getString('start', true));
        if (!startAt) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Invalid start time', description: 'Use `YYYY-MM-DD HH:MM` (UTC) or an ISO time with timezone, for example `2026-12-25T18:00:00+03:00`. The time must be in the future.', color: 'error' })] });
        }
        const type = interaction.options.getString('type') || 'event';
        const selected = interaction.options.getChannel('channel');
        const fallbackKey = type === 'watch_party' ? 'watch-party-general' : 'event-announcements';
        const channel = selected || resolveChannel(guild, lucaConfig.channels?.[fallbackKey] || fallbackKey) || resolveChannel(guild, lucaConfig.channels?.['announcements'] || 'announcements');
        if (!channel || !isTextChannel(channel)) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No announcement channel', description: 'Map the event channels with /setup or pass a channel option.', color: 'error' })] });
        }
        const event = await createEvent(client, guild.id, {
          title: interaction.options.getString('title', true),
          description: interaction.options.getString('description') || '',
          type,
          startAt,
          channelId: channel.id,
          createdBy: interaction.user.id,
          durationMinutes: interaction.options.getInteger('duration_minutes') || 60,
        });
        const message = await channel.send({ embeds: [buildEventEmbed(event, { timezone: lucaConfig.timezone })], components: buildEventButtons(event) });
        await updateEvent(client, guild.id, event.id, { announced: true, announcementMessageId: message.id });
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({
            title: 'Event created',
            description: `**${event.title}**\nWhen: ${formatEventTime(event.startAt, lucaConfig.timezone)}\nWhere: <#${channel.id}>\nEvent ID: \`${event.id}\`\nReminders are sent automatically 60 and 10 minutes before the start.`,
            color: 'success',
          })],
        });
      }

      if (sub === 'list') {
        const events = await getUpcomingEvents(client, guild.id);
        if (events.length === 0) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Upcoming events', description: 'No upcoming events yet. Admins can create one with /event create.', color: 'info' })] });
        }
        const fields = events.slice(0, 12).map((event) => ({
          name: `${EVENT_TYPES[event.type]?.label || 'Event'}: ${event.title}`.slice(0, 256),
          value: `${formatEventTime(event.startAt, lucaConfig.timezone)} (<t:${Math.floor(new Date(event.startAt).getTime() / 1000)}:R>)\nID: \`${event.id}\` | Registered: ${(event.participants || []).length}${event.description ? `\n${event.description.slice(0, 160)}` : ''}`.slice(0, 1024),
        }));
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Upcoming events', color: 'info', fields })] });
      }

      const id = interaction.options.getString('id', true).trim();

      if (sub === 'cancel') {
        const ok = await deleteEvent(client, guild.id, id);
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({ title: ok ? 'Event cancelled' : 'Event not found', description: ok ? `Event \`${id}\` was removed. Its old announcement can be deleted manually if needed.` : `No event with ID \`${id}\`.`, color: ok ? 'success' : 'error' })],
        });
      }

      const events = await getUpcomingEvents(client, guild.id);
      const event = events.find((e) => e.id === id);
      if (!event) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Event not found', description: `No upcoming event with ID \`${id}\`.`, color: 'error' })] });
      }

      if (sub === 'participants') {
        const participants = event.participants || [];
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({
            title: `Participants: ${event.title}`,
            description: participants.length === 0 ? 'No one registered yet.' : participants.map((p, i) => `${i + 1}. <@${p.userId}>${p.name ? ` (${p.name})` : ''}`).join('\n').slice(0, 4000),
            color: 'info',
          })],
        });
      }

      if (sub === 'remind') {
        const channel = guild.channels.cache.get(event.channelId) || resolveChannel(guild, lucaConfig.channels?.['event-announcements'] || 'event-announcements');
        if (!channel || !isTextChannel(channel)) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No channel', description: 'The event has no available announcement channel.', color: 'error' })] });
        }
        await channel.send({ embeds: [buildEventEmbed(event, { timezone: lucaConfig.timezone, reminder: true })], components: buildEventButtons(event) });
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Reminder posted', description: `Reminder for **${event.title}** sent to <#${channel.id}>.`, color: 'success' })] });
      }
    } catch (error) {
      logger.error(`[LUCA /event] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Event command failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};
