import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, updateLucaConfig } from '../../services/luca/store.js';
import { getGuildConfig } from '../../services/config/guildConfig.js';
import { resolveChannel } from '../../services/luca/channels.js';
import { setLockdown, setRaidMode } from '../../services/luca/automod.js';
import { isModeratorMember } from '../../services/luca/permissions.js';
import { EPHEMERAL, DONE, isAdminInteraction } from './modules/lucaUi.js';
import { DEFAULT_ESCALATION, DEFAULT_PROFANITY_WORDS } from '../../config/luca.js';

const RULES_CHOICES = [
  { name: 'Spam / flood (messages per second)', value: 'spam' },
  { name: 'Repeated messages', value: 'duplicate' },
  { name: 'Mention spam', value: 'mentions' },
  { name: 'Discord invite links', value: 'invites' },
  { name: 'Suspicious / shortened links', value: 'links' },
  { name: 'Profanity filter', value: 'profanity' },
  { name: 'Excessive caps', value: 'caps' },
  { name: 'New account flag', value: 'newAccounts' },
  { name: 'Raid detection', value: 'raid' },
];

async function reply(interaction, title, description, color = 'info') {
  return InteractionHelper.safeEditReply(interaction, {
    embeds: [createEmbed({ title, description: String(description).slice(0, 4000), color })],
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('automod')
    .setDescription('Configure LUCA FX automatic moderation and emergency controls')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) => sub.setName('view').setDescription('Show current AutoMod rules and escalation'))
    .addSubcommand((sub) => sub.setName('toggle')
      .setDescription('Turn automatic moderation on or off')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Enable AutoMod').setRequired(true)))
    .addSubcommand((sub) => sub.setName('dryrun')
      .setDescription('Dry run mode: detect and log violations but never punish or delete')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Enable dry run').setRequired(true)))
    .addSubcommand((sub) => sub.setName('escalation')
      .setDescription('Add or replace a punishment step for a strike count')
      .addIntegerOption((o) => o.setName('strikes').setDescription('Strike count that triggers this action').setRequired(true).setMinValue(1).setMaxValue(30))
      .addStringOption((o) => o.setName('action').setDescription('Action').setRequired(true).addChoices(
        { name: 'Warn', value: 'warn' }, { name: 'Timeout', value: 'timeout' }, { name: 'Kick', value: 'kick' }, { name: 'Ban', value: 'ban' },
      ))
      .addIntegerOption((o) => o.setName('duration_minutes').setDescription('Timeout duration in minutes (timeout only)').setMinValue(1).setMaxValue(40320))
      .addBooleanOption((o) => o.setName('require_confirmation').setDescription('Require a moderator to confirm (recommended for ban)')))
    .addSubcommand((sub) => sub.setName('remove_step')
      .setDescription('Remove an escalation step')
      .addIntegerOption((o) => o.setName('strikes').setDescription('Strike count to remove').setRequired(true).setMinValue(1).setMaxValue(30)))
    .addSubcommand((sub) => sub.setName('reset_escalation').setDescription('Restore the default escalation ladder'))
    .addSubcommand((sub) => sub.setName('lockdown')
      .setDescription('Emergency lockdown (admin only)')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Enable or disable lockdown').setRequired(true))
      .addBooleanOption((o) => o.setName('lock_channels').setDescription('Also lock @everyone Send Messages in text channels (reversible)')))
    .addSubcommand((sub) => sub.setName('raidmode')
      .setDescription('Turn raid mode on or off (admin only)')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Enable raid mode').setRequired(true)))
    .addSubcommand((sub) => sub.setName('rule')
      .setDescription('Turn a single AutoMod rule on or off')
      .addStringOption((o) => o.setName('rule').setDescription('Rule').setRequired(true).addChoices(...RULES_CHOICES))
      .addBooleanOption((o) => o.setName('enabled').setDescription('Enable this rule').setRequired(true)))
    .addSubcommand((sub) => sub.setName('allow_invite')
      .setDescription('Allow or block a specific Discord invite code')
      .addStringOption((o) => o.setName('code').setDescription('Invite code (the part after discord.gg/)').setRequired(true))
      .addBooleanOption((o) => o.setName('remove').setDescription('Remove from allowlist instead of adding')))
    .addSubcommand((sub) => sub.setName('allow_domain')
      .setDescription('Allow a link domain, or remove it from the allowlist')
      .addStringOption((o) => o.setName('domain').setDescription('Domain, example youtube.com').setRequired(true))
      .addBooleanOption((o) => o.setName('remove').setDescription('Remove from allowlist instead of adding')))
    .addSubcommand((sub) => sub.setName('exempt_role')
      .setDescription('Exempt a role from AutoMod')
      .addRoleOption((o) => o.setName('role').setDescription('Role to exempt').setRequired(true))
      .addBooleanOption((o) => o.setName('remove').setDescription('Remove exemption')))
    .addSubcommand((sub) => sub.setName('exempt_channel')
      .setDescription('Exempt a channel from AutoMod')
      .addChannelOption((o) => o.setName('channel').setDescription('Channel to exempt').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addBooleanOption((o) => o.setName('remove').setDescription('Remove exemption')))
    .addSubcommand((sub) => sub.setName('profanity')
      .setDescription('Add or remove a filtered word')
      .addStringOption((o) => o.setName('word').setDescription('Word').setRequired(true))
      .addBooleanOption((o) => o.setName('remove').setDescription('Remove the word instead of adding')))
    .addSubcommand((sub) => sub.setName('ai_review')
      .setDescription('AI flag-only review of borderline messages (never punishes)')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Enable AI review flags').setRequired(true))),

  category: 'Luca',

  async execute(interaction, config, client) {
    const guild = interaction.guild;
    const guildConfig = config || await getGuildConfig(client, guild.id);
    const lucaConfig = await getLucaConfig(client, guild.id);
    if (!isModeratorMember(interaction.member, guildConfig, lucaConfig)) {
      await interaction.reply({ embeds: [createEmbed({ title: 'Permission needed', description: 'Only moderators can use /automod.', color: 'error' })], ...EPHEMERAL }).catch(() => {});
      return;
    }
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;

    const sub = interaction.options.getSubcommand();
    try {
      if (sub === 'view') {
        const m = lucaConfig.moderation;
        const rules = Object.entries(m.rules || {}).map(([key, rule]) => `- ${key}: ${rule?.enabled ? 'ON' : 'OFF'}`).join('\n');
        const steps = (m.escalation || []).map((step) => `${step.strikes} strike(s) -> ${step.action}${step.action === 'timeout' ? ` (${step.durationMinutes || 60}m)` : ''}${step.requireConfirmation ? ' (needs confirmation)' : ''}`).join('\n') || 'none';
        return reply(interaction, 'AutoMod settings', [
          `AutoMod: **${m.enabled ? 'ON' : 'OFF'}** | Dry run: **${m.dryRun ? 'ON' : 'OFF'}**`,
          `Strike window: ${m.strikeWindowHours} hours | Log channel: ${m.logChannelId ? `<#${m.logChannelId}>` : 'not set'}`,
          `Lockdown: **${m.lockdown?.active ? 'ACTIVE' : 'off'}** | Raid mode: **${m.raid?.active ? 'ACTIVE' : 'off'}**`,
          `AI review flags: ${m.aiReview?.enabled ? 'ON' : 'OFF'} (never punishes)`,
          '', 'Rules:', rules,
          '', 'Escalation:', steps,
          '', `Allowed domains: ${(m.rules?.links?.allowDomains || []).join(', ') || 'none'}`,
          `Allowed invites: ${(m.rules?.invites?.allowCodes || []).join(', ') || 'none (own server allowed)'}`,
          `Exempt roles: ${(m.exemptRoles || []).map((id) => `<@&${id}>`).join(', ') || 'none'}`,
          `Exempt channels: ${(m.exemptChannels || []).map((id) => `<#${id}>`).join(', ') || 'none'}`,
        ].join('\n'));
      }

      if (sub === 'toggle') {
        const enabled = interaction.options.getBoolean('enabled', true);
        await updateLucaConfig(client, guild.id, { moderation: { enabled } });
        return reply(interaction, 'AutoMod updated', `AutoMod is now **${enabled ? 'enabled' : 'disabled'}**.`, 'success');
      }

      if (sub === 'dryrun') {
        const enabled = interaction.options.getBoolean('enabled', true);
        await updateLucaConfig(client, guild.id, { moderation: { dryRun: enabled } });
        return reply(interaction, 'Dry run updated', `Dry run is now **${enabled ? 'ON (no messages deleted, no punishments)' : 'OFF (real actions enabled)'}**.`, enabled ? 'info' : 'warning');
      }

      if (sub === 'escalation') {
        const strikes = interaction.options.getInteger('strikes', true);
        const action = interaction.options.getString('action', true);
        const duration = interaction.options.getInteger('duration_minutes');
        const confirmOpt = interaction.options.getBoolean('require_confirmation');
        const steps = [...(lucaConfig.moderation.escalation || [])].filter((s) => Number(s.strikes) !== strikes);
        steps.push({
          strikes,
          action,
          durationMinutes: action === 'timeout' ? Math.max(1, duration || 60) : 0,
          requireConfirmation: action === 'ban' ? (confirmOpt ?? true) : false,
        });
        steps.sort((a, b) => a.strikes - b.strikes);
        await updateLucaConfig(client, guild.id, { moderation: { escalation: steps } });
        return reply(interaction, 'Escalation updated', steps.map((s) => `${s.strikes} -> ${s.action}${s.action === 'timeout' ? ` (${s.durationMinutes}m)` : ''}${s.requireConfirmation ? ' [confirm]' : ''}`).join('\n'), 'success');
      }

      if (sub === 'remove_step') {
        const strikes = interaction.options.getInteger('strikes', true);
        const steps = (lucaConfig.moderation.escalation || []).filter((s) => Number(s.strikes) !== strikes);
        await updateLucaConfig(client, guild.id, { moderation: { escalation: steps } });
        return reply(interaction, 'Escalation updated', steps.map((s) => `${s.strikes} -> ${s.action}`).join('\n') || 'No steps left. AutoMod will only delete and log.', 'success');
      }

      if (sub === 'reset_escalation') {
        await updateLucaConfig(client, guild.id, { moderation: { escalation: DEFAULT_ESCALATION.map((s) => ({ ...s })) } });
        return reply(interaction, 'Escalation reset', 'Default ladder restored: 1 warn, 3 timeout (60m), 5 kick, 7 ban (needs moderator confirmation).', 'success');
      }

      if (sub === 'lockdown') {
        if (!isAdminInteraction(interaction)) return reply(interaction, 'Permission needed', 'Only administrators can use lockdown.', 'error');
        const enabled = interaction.options.getBoolean('enabled', true);
        const lockChannels = interaction.options.getBoolean('lock_channels') ?? false;
        const { lockedChannelIds } = await setLockdown(client, guild, enabled, { lockChannels, actorId: interaction.user.id });
        return reply(interaction, enabled ? 'Lockdown enabled' : 'Lockdown disabled', enabled ? `Lockdown is active.${lockChannels ? ` Locked ${lockedChannelIds.length} channel(s).` : ''}` : 'Lockdown is off. Locked permissions were restored.', enabled ? 'warning' : 'success');
      }

      if (sub === 'raidmode') {
        if (!isAdminInteraction(interaction)) return reply(interaction, 'Permission needed', 'Only administrators can use raid mode.', 'error');
        const enabled = interaction.options.getBoolean('enabled', true);
        await setRaidMode(client, guild, enabled);
        return reply(interaction, enabled ? 'Raid mode enabled' : 'Raid mode disabled', enabled ? 'Raid mode is active for 30 minutes. Invite and link spam is treated as high severity.' : 'Raid mode is off.', enabled ? 'warning' : 'success');
      }

      if (sub === 'rule') {
        const rule = interaction.options.getString('rule', true);
        const enabled = interaction.options.getBoolean('enabled', true);
        const rules = { ...lucaConfig.moderation.rules };
        if (!rules[rule]) return reply(interaction, 'Unknown rule', 'Use /automod view to see rule names.', 'error');
        rules[rule] = { ...rules[rule], enabled };
        await updateLucaConfig(client, guild.id, { moderation: { rules } });
        return reply(interaction, 'Rule updated', `Rule **${rule}** is now **${enabled ? 'ON' : 'OFF'}**.`, 'success');
      }

      if (sub === 'allow_invite') {
        const code = interaction.options.getString('code', true).trim().replace(/^.*\//, '');
        const remove = interaction.options.getBoolean('remove') ?? false;
        const rules = { ...lucaConfig.moderation.rules };
        const list = new Set((rules.invites?.allowCodes || []).map((c) => String(c).toLowerCase()));
        if (remove) list.delete(code.toLowerCase()); else list.add(code.toLowerCase());
        rules.invites = { ...(rules.invites || {}), enabled: true, allowCodes: [...list] };
        await updateLucaConfig(client, guild.id, { moderation: { rules } });
        return reply(interaction, 'Invite allowlist updated', `Allowed invite codes: ${[...list].join(', ') || 'none'}.`, 'success');
      }

      if (sub === 'allow_domain') {
        const domain = interaction.options.getString('domain', true).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
        const remove = interaction.options.getBoolean('remove') ?? false;
        const rules = { ...lucaConfig.moderation.rules };
        const list = new Set((rules.links?.allowDomains || []).map((d) => String(d).toLowerCase()));
        if (remove) list.delete(domain); else list.add(domain);
        rules.links = { ...(rules.links || {}), enabled: true, allowDomains: [...list] };
        await updateLucaConfig(client, guild.id, { moderation: { rules } });
        return reply(interaction, 'Link allowlist updated', `Allowed domains: ${[...list].join(', ') || 'none'}.`, 'success');
      }

      if (sub === 'exempt_role') {
        const role = interaction.options.getRole('role', true);
        const remove = interaction.options.getBoolean('remove') ?? false;
        const set = new Set(lucaConfig.moderation.exemptRoles || []);
        if (remove) set.delete(role.id); else set.add(role.id);
        await updateLucaConfig(client, guild.id, { moderation: { exemptRoles: [...set] } });
        return reply(interaction, 'Role exemption updated', `Exempt roles: ${[...set].map((id) => `<@&${id}>`).join(', ') || 'none'}.`, 'success');
      }

      if (sub === 'exempt_channel') {
        const channel = interaction.options.getChannel('channel', true);
        const remove = interaction.options.getBoolean('remove') ?? false;
        const set = new Set(lucaConfig.moderation.exemptChannels || []);
        if (remove) set.delete(channel.id); else set.add(channel.id);
        await updateLucaConfig(client, guild.id, { moderation: { exemptChannels: [...set] } });
        return reply(interaction, 'Channel exemption updated', `Exempt channels: ${[...set].map((id) => `<#${id}>`).join(', ') || 'none'}.`, 'success');
      }

      if (sub === 'profanity') {
        const word = interaction.options.getString('word', true).trim().toLowerCase();
        const remove = interaction.options.getBoolean('remove') ?? false;
        const rules = { ...lucaConfig.moderation.rules };
        const set = new Set((rules.profanity?.words || DEFAULT_PROFANITY_WORDS).map((w) => String(w).toLowerCase()));
        if (remove) set.delete(word); else set.add(word);
        rules.profanity = { ...(rules.profanity || {}), enabled: true, words: [...set] };
        await updateLucaConfig(client, guild.id, { moderation: { rules } });
        return reply(interaction, 'Profanity filter updated', `${set.size} word(s) in the filter list.`, 'success');
      }

      if (sub === 'ai_review') {
        const enabled = interaction.options.getBoolean('enabled', true);
        await updateLucaConfig(client, guild.id, { moderation: { aiReview: { ...(lucaConfig.moderation.aiReview || {}), enabled, action: 'flag', minConfidence: 0.85 } } });
        return reply(interaction, 'AI review updated', `AI review flags are **${enabled ? 'ON' : 'OFF'}**. AI can only flag and post a review note. It never deletes or punishes.`, 'success');
      }

      return reply(interaction, 'Unknown subcommand', 'Use /automod view.', 'error');
    } catch (error) {
      logger.error(`[LUCA /automod] ${error.message}`);
      return reply(interaction, 'AutoMod command failed', error.message, 'error');
    }
  },
};
