import { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, appendHistory } from '../../services/luca/store.js';
import { resolveChannel, isTextChannel } from '../../services/luca/channels.js';
import { isModeratorMember } from '../../services/luca/permissions.js';
import { EPHEMERAL } from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('golive')
    .setDescription('Announce that a creator is live now in go-live-notifications')
    .addStringOption((o) => o.setName('title').setDescription('Stream title').setRequired(true).setMaxLength(150))
    .addStringOption((o) => o.setName('url').setDescription('Stream link (https://...)').setRequired(true).setMaxLength(300))
    .addStringOption((o) => o.setName('creator').setDescription('Creator name').setMaxLength(80))
    .addStringOption((o) => o.setName('game').setDescription('Game or category').setMaxLength(80)),

  category: 'Luca',

  async execute(interaction, config, client) {
    const guild = interaction.guild;
    const lucaConfig = await getLucaConfig(client, guild.id);
    if (!isModeratorMember(interaction.member, config, lucaConfig)) {
      await interaction.reply({ embeds: [createEmbed({ title: 'Permission needed', description: 'Only staff or moderators can send go-live announcements. Ask an admin to set up Twitch auto notifications for creators.', color: 'error' })], ...EPHEMERAL }).catch(() => {});
      return;
    }
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;

    try {
      const url = interaction.options.getString('url', true).trim();
      if (!/^https?:\/\//i.test(url)) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Invalid URL', description: 'The stream link must start with http:// or https://', color: 'error' })] });
      }
      const channel = resolveChannel(guild, lucaConfig.channels?.['go-live-notifications'] || 'go-live-notifications');
      if (!channel || !isTextChannel(channel)) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No channel', description: 'Map the go-live-notifications channel with /setup first.', color: 'error' })] });
      }
      const creator = interaction.options.getString('creator') || interaction.user.username;
      const game = interaction.options.getString('game');
      const embed = createEmbed({
        title: `${creator} is live now`,
        description: interaction.options.getString('title', true),
        color: 'error',
        url,
        fields: [
          { name: 'Creator', value: creator.slice(0, 100), inline: true },
          ...(game ? [{ name: 'Game', value: game.slice(0, 100), inline: true }] : []),
          { name: 'Watch', value: `[Open stream](${url})`, inline: false },
        ],
      });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Watch now').setStyle(ButtonStyle.Link).setURL(url),
      );
      const message = await channel.send({ embeds: [embed], components: [row] });
      await appendHistory(client, guild.id, { feature: 'go_live', dedupeKey: `golive:manual:${message.id}`, channelId: channel.id, messageId: message.id, posted: true, by: interaction.user.id });
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Go-live posted', description: `Announced in <#${channel.id}>.`, color: 'success' })] });
    } catch (error) {
      logger.error(`[LUCA /golive] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Go-live failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};
