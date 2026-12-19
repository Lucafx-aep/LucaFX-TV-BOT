import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { getEvents } from '../../../services/luca/store.js';
import { updateEvent } from '../../../services/luca/events.js';
import { EPHEMERAL } from '../../../commands/Luca/modules/lucaUi.js';

export default {
  name: 'luca_wp',
  async execute(interaction, client, args = []) {
    if (!interaction.guild) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const [action, eventId] = args;
    try {
      const events = await getEvents(client, interaction.guildId);
      const event = events.find((e) => e.id === eventId);
      if (!event) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Event not found', description: 'This event no longer exists.', color: 'error' })] });
      }
      if (Date.now() > new Date(event.endsAt || event.startAt).getTime() + 60 * 60000) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Event ended', description: 'Registration is closed for this event.', color: 'info' })] });
      }
      const participants = Array.isArray(event.participants) ? [...event.participants] : [];
      const exists = participants.some((p) => p.userId === interaction.user.id);
      let text;

      if (action === 'leave') {
        if (!exists) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Not registered', description: 'You are not on the list for this event.', color: 'info' })] });
        }
        const next = participants.filter((p) => p.userId !== interaction.user.id);
        await updateEvent(client, interaction.guildId, event.id, { participants: next });
        text = `You left **${event.title}**. Registered members: **${next.length}**.`;
      } else {
        if (exists) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Already registered', description: `You are registered for **${event.title}**. Current count: **${participants.length}**.`, color: 'info' })] });
        }
        participants.push({ userId: interaction.user.id, name: interaction.member?.displayName || interaction.user.username, registeredAt: Date.now() });
        await updateEvent(client, interaction.guildId, event.id, { participants });
        text = `You are registered for **${event.title}**! Current count: **${participants.length}**. You will get reminders before it starts.`;
      }

      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({ title: action === 'leave' ? 'Registration removed' : 'Registered', description: text, color: 'success' })],
      });
    } catch (error) {
      logger.error(`[LUCA watchparty] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Registration failed', description: 'Please try again in a moment.', color: 'error' })] });
    }
  },
};
