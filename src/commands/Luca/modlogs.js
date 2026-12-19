import { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getModerationCases } from '../../utils/moderation.js';
import { WarningService } from '../../services/moderation/warningService.js';
import { getLucaConfig, getPending, getAppeals, getViolations } from '../../services/luca/store.js';
import { resolveAppeal } from '../../services/luca/automod.js';
import { isModeratorMember } from '../../services/luca/permissions.js';
import { EPHEMERAL } from './modules/lucaUi.js';

function ts(ms) {
  if (!ms) return 'unknown time';
  return `<t:${Math.floor(Number(ms) / 1000)}:f>`;
}

export default {
  data: new SlashCommandBuilder()
    .setName('modlogs')
    .setDescription('View moderation cases, warnings, AutoMod violations, pending bans and appeals')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) => sub.setName('user')
      .setDescription('Show moderation history for a member')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)))
    .addSubcommand((sub) => sub.setName('recent')
      .setDescription('Show recent moderation cases')
      .addIntegerOption((o) => o.setName('limit').setDescription('How many cases (1-20)').setMinValue(1).setMaxValue(20)))
    .addSubcommand((sub) => sub.setName('case')
      .setDescription('Show one moderation case by its number')
      .addIntegerOption((o) => o.setName('id').setDescription('Case number').setRequired(true).setMinValue(1)))
    .addSubcommand((sub) => sub.setName('pending').setDescription('Show AutoMod bans waiting for moderator confirmation'))
    .addSubcommand((sub) => sub.setName('appeals').setDescription('Show pending ban appeals'))
    .addSubcommand((sub) => sub.setName('appeal')
      .setDescription('Resolve a pending appeal')
      .addStringOption((o) => o.setName('id').setDescription('Appeal ID from /modlogs appeals').setRequired(true))
      .addStringOption((o) => o.setName('action').setDescription('Decision').setRequired(true).addChoices({ name: 'Approve', value: 'approved' }, { name: 'Deny', value: 'denied' }))
      .addStringOption((o) => o.setName('note').setDescription('Optional note sent to the member'))),

  category: 'Luca',

  async execute(interaction, config, client) {
    const guild = interaction.guild;
    const lucaConfig = await getLucaConfig(client, guild.id);
    if (!isModeratorMember(interaction.member, config, lucaConfig)) {
      await interaction.reply({ embeds: [createEmbed({ title: 'Permission needed', description: 'Only moderators can view moderation logs.', color: 'error' })], ...EPHEMERAL }).catch(() => {});
      return;
    }
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const sub = interaction.options.getSubcommand();

    try {
      if (sub === 'user') {
        const user = interaction.options.getUser('user', true);
        const warnings = await WarningService.getWarnings(guild.id, user.id).catch(() => []);
        const cases = await getModerationCases(guild.id, { userId: user.id, limit: 15 }).catch(() => []);
        const violations = await getViolations(client, guild.id, user.id);

        const fields = [
          { name: `Warnings (${warnings.length})`, value: warnings.length === 0 ? 'None' : warnings.slice(-8).map((w) => `- ${ts(w.timestamp)} by <@${w.moderatorId}>: ${String(w.reason).slice(0, 120)}`).join('\n').slice(0, 1024) },
          { name: `Moderation cases (${cases.length})`, value: cases.length === 0 ? 'None' : cases.slice(0, 8).map((c) => `- #${c.caseId} ${c.action} by ${String(c.executor || 'moderator').split(' (')[0]}: ${String(c.reason || '').slice(0, 90)}`).join('\n').slice(0, 1024) },
          { name: `AutoMod violations (${violations.length})`, value: violations.length === 0 ? 'None' : violations.slice(-8).map((v) => `- ${ts(v.at)} ${(v.types || []).join(', ')} -> ${v.action || 'logged'}`).join('\n').slice(0, 1024) },
        ];
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({ title: `Moderation history: ${user.tag}`, description: `User ID: ${user.id}`, color: 'warning', fields, thumbnail: user.displayAvatarURL() })],
        });
      }

      if (sub === 'recent') {
        const limit = interaction.options.getInteger('limit') || 10;
        const cases = await getModerationCases(guild.id, { limit }).catch(() => []);
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({
            title: 'Recent moderation cases',
            description: cases.length === 0 ? 'No moderation cases recorded yet.' : cases.slice(0, limit).map((c) => `**#${c.caseId}** ${c.action} - ${String(c.target || '').split(' (')[0]} | ${ts(c.createdAt ? new Date(c.createdAt).getTime() : null)}`).join('\n').slice(0, 4000),
            color: 'info',
          })],
        });
      }

      if (sub === 'case') {
        const id = interaction.options.getInteger('id', true);
        const cases = await getModerationCases(guild.id, { limit: 1000 }).catch(() => []);
        const found = cases.find((c) => Number(c.caseId) === id);
        if (!found) return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Case not found', description: `No case with number ${id}.`, color: 'error' })] });
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({
            title: `Case #${found.caseId}: ${found.action}`,
            color: 'warning',
            fields: [
              { name: 'Target', value: String(found.target || 'unknown'), inline: true },
              { name: 'Moderator', value: String(found.executor || 'unknown'), inline: true },
              { name: 'Date', value: ts(found.createdAt ? new Date(found.createdAt).getTime() : null), inline: true },
              { name: 'Reason', value: String(found.reason || 'No reason').slice(0, 1000) },
              ...(found.duration ? [{ name: 'Duration', value: String(found.duration), inline: true }] : []),
            ],
          })],
        });
      }

      if (sub === 'pending') {
        const pending = (await getPending(client, guild.id)).filter((item) => item.type === 'automod_ban' && item.status === 'pending');
        if (pending.length === 0) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Pending AutoMod bans', description: 'No AutoMod bans are waiting for confirmation.', color: 'info' })] });
        }
        const components = [];
        const lines = pending.slice(0, 5).map((item) => `**${item.userTag}** (${item.userId}) - ${String(item.reason).slice(0, 140)}\nID: \`${item.id}\``);
        for (const item of pending.slice(0, 4)) {
          components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`luca_modconfirm:${item.id}:approve`).setLabel(`Confirm ban ${item.userTag}`.slice(0, 80)).setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`luca_modconfirm:${item.id}:deny`).setLabel('Deny').setStyle(ButtonStyle.Secondary),
          ));
        }
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({ title: 'Pending AutoMod bans', description: lines.join('\n\n').slice(0, 4000), color: 'warning' })],
          components,
        });
      }

      if (sub === 'appeals') {
        const appeals = (await getAppeals(client, guild.id)).filter((a) => a.status === 'pending');
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({
            title: 'Pending appeals',
            description: appeals.length === 0 ? 'No pending appeals.' : appeals.map((a) => `**${a.id}** - <@${a.userId}> (case ${a.caseId || 'n/a'}) ${ts(a.createdAt)}\n${String(a.reason).slice(0, 300)}`).join('\n\n').slice(0, 4000),
            color: 'info',
          })],
        });
      }

      if (sub === 'appeal') {
        const id = interaction.options.getString('id', true).trim();
        const action = interaction.options.getString('action', true);
        const note = interaction.options.getString('note') || '';
        const result = await resolveAppeal(client, guild, id, action, interaction.user, note);
        if (!result.ok) return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Appeal not resolved', description: result.error, color: 'error' })] });
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: `Appeal ${action}`, description: `Appeal ${id} was marked **${action}** and the member was notified (if DMs are open).`, color: action === 'approved' ? 'success' : 'info' })] });
      }
    } catch (error) {
      logger.error(`[LUCA /modlogs] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Modlogs failed', description: error.message, color: 'error' })] });
    }
  },
};
