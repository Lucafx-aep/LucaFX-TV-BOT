import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, appendHistory } from '../../services/luca/store.js';
import { resolveChannel, isTextChannel } from '../../services/luca/channels.js';
import { EPHEMERAL } from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('Send a suggestion to the LUCA FX server-feedback channel')
    .addStringOption((o) => o.setName('suggestion').setDescription('Your suggestion').setRequired(true).setMaxLength(1000))
    .addBooleanOption((o) => o.setName('anonymous').setDescription('Hide your name from the suggestion post')),

  category: 'Luca',

  async execute(interaction, config, client) {
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const guild = interaction.guild;
    try {
      const lucaConfig = await getLucaConfig(client, guild.id);
      const channel = resolveChannel(guild, lucaConfig.channels?.['server-feedback'] || 'server-feedback')
        || resolveChannel(guild, lucaConfig.channels?.['vip-feedback'] || '');
      if (!channel || !isTextChannel(channel)) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Feedback channel not found', description: 'Staff have not mapped the server-feedback channel yet. Please contact staff directly.', color: 'warning' })] });
      }
      const anonymous = interaction.options.getBoolean('anonymous') ?? false;
      const text = interaction.options.getString('suggestion', true);
      const embed = createEmbed({
        title: 'New Server Suggestion',
        description: text,
        color: 'info',
        fields: [
          { name: 'From', value: anonymous ? 'Anonymous member' : `<@${interaction.user.id}>`, inline: true },
          { name: 'How to vote', value: 'React with 👍 or 👎', inline: true },
        ],
      });
      const message = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      await message.react('👍').catch(() => {});
      await message.react('👎').catch(() => {});
      await appendHistory(client, guild.id, { feature: 'suggestion', dedupeKey: `suggest:${message.id}`, channelId: channel.id, messageId: message.id, posted: true });
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Suggestion sent', description: `Thank you! Your suggestion was posted in <#${channel.id}>.`, color: 'success' })] });
    } catch (error) {
      logger.error(`[LUCA /suggest] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Suggestion failed', description: 'Could not post your suggestion right now.', color: 'error' })] });
    }
  },
};
