import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getUserLevelData, getLeaderboard, getXpForLevel } from '../../utils/database.js';
import { getLucaConfig, getEvents, getViolations } from '../../services/luca/store.js';

export default {
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Show a member profile with level, XP and community activity')
    .addUserOption((o) => o.setName('user').setDescription('Member (default: you)')),

  category: 'Luca',

  async execute(interaction, config, client) {
    const deferred = await InteractionHelper.safeDefer(interaction);
    if (!deferred) return;
    const guild = interaction.guild;
    try {
      const user = interaction.options.getUser('user') || interaction.user;
      const member = await guild.members.fetch(user.id).catch(() => null);
      const lucaConfig = await getLucaConfig(client, guild.id);

      const [levelData, leaderboard, events, violations] = await Promise.all([
        getUserLevelData(client, guild.id, user.id).catch(() => ({ xp: 0, level: 0, totalXp: 0 })),
        getLeaderboard(client, guild.id, 100).catch(() => []),
        getEvents(client, guild.id).catch(() => []),
        getViolations(client, guild.id, user.id).catch(() => []),
      ]);
      const rankEntry = leaderboard.find((entry) => entry.userId === user.id);
      const upcoming = events.filter((e) => (e.participants || []).some((p) => p.userId === user.id));
      const xpNeeded = getXpForLevel((levelData.level || 0) + 1);

      const badges = [];
      if (member) {
        if (lucaConfig.roles?.vip && member.roles.cache.has(lucaConfig.roles.vip)) badges.push('VIP');
        if (lucaConfig.roles?.staff && member.roles.cache.has(lucaConfig.roles.staff)) badges.push('Staff');
        if (lucaConfig.roles?.moderator && member.roles.cache.has(lucaConfig.roles.moderator)) badges.push('Moderator');
        if (member.id === guild.ownerId) badges.push('Owner');
      }

      const fields = [
        { name: 'Level', value: `${levelData.level || 0}${rankEntry ? ` (rank #${rankEntry.rank})` : ''}`, inline: true },
        { name: 'XP', value: `${levelData.xp || 0} / ${xpNeeded}`, inline: true },
        { name: 'Total XP', value: String(levelData.totalXp || 0), inline: true },
        { name: 'Server', value: `Joined: ${member?.joinedTimestamp ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'unknown'}\nAccount created: <t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
        { name: 'Community', value: `Registered events: ${upcoming.length}\nAutoMod records: ${violations.length}`, inline: true },
        { name: 'Roles', value: badges.join(', ') || 'Member', inline: true },
      ];

      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({
          title: `Profile: ${member?.displayName || user.username}`,
          description: `<@${user.id}>`,
          color: 'primary',
          thumbnail: user.displayAvatarURL(),
          fields,
        })],
      });
    } catch (error) {
      logger.error(`[LUCA /profile] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Profile failed', description: 'Could not load this profile right now.', color: 'error' })] });
    }
  },
};
