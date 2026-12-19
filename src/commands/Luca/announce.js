import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, appendHistory } from '../../services/luca/store.js';
import { resolveChannel, isTextChannel } from '../../services/luca/channels.js';
import { EPHEMERAL, denyIfNotAdmin } from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Post a formatted announcement to a LUCA FX channel (admin only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((o) => o.setName('title').setDescription('Announcement title').setRequired(true).setMaxLength(200))
    .addStringOption((o) => o.setName('message').setDescription('Announcement text').setRequired(true).setMaxLength(3000))
    .addChannelOption((o) => o.setName('channel').setDescription('Channel (default: the mapped announcements channel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addBooleanOption((o) => o.setName('ping_everyone').setDescription('Also ping @everyone (default false)')),

  category: 'Luca',

  async execute(interaction, config, client) {
    if (await denyIfNotAdmin(interaction)) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const guild = interaction.guild;

    try {
      const lucaConfig = await getLucaConfig(client, guild.id);
      const selected = interaction.options.getChannel('channel');
      const channel = selected || resolveChannel(guild, lucaConfig.channels?.announcements || 'announcements');
      if (!channel || !isTextChannel(channel)) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No announcement channel', description: 'No destination found. Mention a channel or map "announcements" with /setup.', color: 'error' })] });
      }
      const title = interaction.options.getString('title', true);
      const message = interaction.options.getString('message', true);
      const ping = interaction.options.getBoolean('ping_everyone') ?? false;

      const embed = createEmbed({
        title,
        description: message,
        color: 'primary',
        fields: [{ name: 'Posted by', value: `<@${interaction.user.id}>`, inline: true }],
      });
      const sent = await channel.send({
        content: ping ? '@everyone' : undefined,
        embeds: [embed],
        allowedMentions: ping ? { parse: ['everyone'] } : { parse: [] },
      });
      await appendHistory(client, guild.id, { feature: 'announcement', dedupeKey: `announce:${sent.id}`, channelId: channel.id, messageId: sent.id, posted: true, by: interaction.user.id });

      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Announcement posted', description: `Sent to <#${channel.id}>.`, color: 'success' })] });
    } catch (error) {
      logger.error(`[LUCA /announce] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Announcement failed', description: error.message, color: 'error' })] });
    }
  },
};
