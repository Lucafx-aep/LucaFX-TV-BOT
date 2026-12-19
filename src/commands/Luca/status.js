import { SlashCommandBuilder, PermissionFlagsBits, version as djsVersion } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { getLucaConfig, getPending } from '../../services/luca/store.js';
import { getSchedulerStatus } from '../../services/luca/scheduler.js';
import { getGeminiPublicStatus, isGeminiConfigured } from '../../services/luca/gemini.js';
import { isTmdbConfigured } from '../../services/luca/media.js';
import { buildServerSnapshot } from '../../services/luca/channels.js';
import { resolveFeatureChannel } from '../../services/luca/channels.js';
import { EPHEMERAL, denyIfNotAdmin } from './modules/lucaUi.js';
import { getEvents } from '../../services/luca/store.js';

function formatUptime(seconds) {
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

export default {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show LUCA FX bot status, database, scheduler, AutoMod and AI status')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  category: 'Luca',

  async execute(interaction, config, client) {
    if (await denyIfNotAdmin(interaction)) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;

    const guild = interaction.guild;
    const lucaConfig = await getLucaConfig(client, guild.id);
    const dbStatus = client.db?.getStatus?.() || { connectionType: 'unknown', isDegraded: true };
    const scheduler = getSchedulerStatus();
    const gemini = getGeminiPublicStatus();
    const snapshot = buildServerSnapshot(guild);
    const events = await getEvents(client, guild.id);
    const pending = await getPending(client, guild.id);
    const pendingCount = pending.filter((p) => p.status === 'pending').length;

    const featureMapped = Object.entries(lucaConfig.features || {})
      .filter(([key, feature]) => feature.enabled)
      .map(([key]) => `${key}: ${resolveFeatureChannel(guild, lucaConfig, key) ? 'ready' : 'NO CHANNEL'}`);

    const fields = [
      { name: 'Bot', value: `Online: **${client.isReady() ? 'yes' : 'no'}**\nPing: **${Math.round(client.ws.ping)}ms**\nUptime: **${formatUptime(process.uptime())}**\nDiscord.js: ${djsVersion}`, inline: true },
      { name: 'Database', value: `Type: **${dbStatus.connectionType}**\nPersistent: **${dbStatus.isDegraded ? 'NO (memory fallback)' : 'yes'}**`, inline: true },
      { name: 'Scheduler', value: `Running: **${scheduler.running ? 'yes' : 'no'}**\nLast tick: ${scheduler.lastTick ? `<t:${Math.floor(scheduler.lastTick / 1000)}:R>` : 'not yet'}\nLast summary: ${scheduler.lastTickSummary ? `${scheduler.lastTickSummary.posted} posted, ${scheduler.lastTickSummary.skipped} skipped, ${scheduler.lastTickSummary.errors} errors` : 'n/a'}`, inline: true },
      { name: 'Setup', value: `Completed: **${lucaConfig.setupCompleted ? 'yes' : 'no'}**\nTimezone: **${lucaConfig.timezone}**\nMapped channels: **${Object.values(lucaConfig.channels || {}).filter((id) => guild.channels.cache.has(id)).length}/${snapshot.mapping.missing.length + Object.keys(snapshot.mapping.channels).length}**`, inline: true },
      { name: 'AutoMod', value: `Enabled: **${lucaConfig.moderation?.enabled ? 'yes' : 'no'}**${lucaConfig.moderation?.dryRun ? ' (dry run)' : ''}\nLockdown: **${lucaConfig.moderation?.lockdown?.active ? 'ACTIVE' : 'off'}**\nRaid mode: **${lucaConfig.moderation?.raid?.active ? 'ACTIVE' : 'off'}**\nMod log: ${lucaConfig.moderation?.logChannelId ? `<#${lucaConfig.moderation.logChannelId}>` : 'not set'}`, inline: true },
      { name: 'AI (Gemini)', value: `Enabled: **${lucaConfig.ai?.enabled ? 'yes' : 'no'}**\nKey configured: **${isGeminiConfigured() ? 'yes' : 'no'}**\nModel: ${gemini.model}\nTMDB key: **${isTmdbConfigured() ? 'yes' : 'no'}**`, inline: true },
      { name: 'Automation readiness', value: featureMapped.length === 0 ? 'No features enabled.' : featureMapped.slice(0, 20).join('\n'), inline: false },
      { name: 'Events / Pending', value: `Upcoming/known events: **${events.length}**\nPending confirmations: **${pendingCount}**`, inline: true },
    ];

    await InteractionHelper.safeEditReply(interaction, {
      embeds: [createEmbed({ title: 'LUCA FX System Status', color: 'info', fields })],
    });
  },
};
