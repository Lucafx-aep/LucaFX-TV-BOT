import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { getGuildConfig } from '../../../services/config/guildConfig.js';
import { getLucaConfig } from '../../../services/luca/store.js';
import {
  buildSetupOverview, applyChannelMapping, createMissingDefaultRoles, configureGuildIntegration,
  isAdminInteraction, EPHEMERAL,
} from '../../../commands/Luca/modules/lucaUi.js';

export default {
  name: 'luca_setup',
  async execute(interaction, client, args = []) {
    if (!interaction.guild) return;
    if (!isAdminInteraction(interaction)) {
      await interaction.reply({ embeds: [createEmbed({ title: 'Admin only', description: 'Only administrators can run the setup wizard.', color: 'error' })], ...EPHEMERAL }).catch(() => {});
      return;
    }
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const action = args[0] || '';
    const guild = interaction.guild;

    try {
      if (action === 'cancel') {
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({ title: 'Setup cancelled', description: 'No server settings were changed.', color: 'info' })],
        });
      }

      if (action === 'apply') {
        const { mappedCount, mapping } = await applyChannelMapping(client, guild, interaction.user.id);
        const freshConfig = await getLucaConfig(client, guild.id);
        const guildConfig = await getGuildConfig(client, guild.id);
        const { embed, row } = buildSetupOverview(guild, freshConfig, guildConfig);
        const note = createEmbed({
          title: 'Mapping applied',
          description: `Matched **${Object.keys(mapping.channels).length}** screenshot channels and saved **${mappedCount}** mappings. No channels were created or renamed. Next: press "2. Create missing roles" (optional) and "3. Finish setup".`,
          color: 'success',
        });
        return InteractionHelper.safeEditReply(interaction, { embeds: [note, embed], components: [row] });
      }

      if (action === 'roles') {
        const result = await createMissingDefaultRoles(client, guild, interaction.user.id);
        const freshConfig = await getLucaConfig(client, guild.id);
        const guildConfig = await getGuildConfig(client, guild.id);
        const { embed, row } = buildSetupOverview(guild, freshConfig, guildConfig);
        const note = createEmbed({
          title: 'Roles step complete',
          description: [
            `Created: ${result.created.length > 0 ? result.created.join(', ') : 'none'}`,
            `Already existed (reused, no duplicates): ${result.existing.length > 0 ? result.existing.join(', ') : 'none'}`,
            `Failed: ${result.failed.length > 0 ? result.failed.join(', ') : 'none'}`,
            'No role receives Administrator permission.',
          ].join('\n'),
          color: result.failed.length > 0 ? 'warning' : 'success',
        });
        return InteractionHelper.safeEditReply(interaction, { embeds: [note, embed], components: [row] });
      }

      if (action === 'finish') {
        const current = await getLucaConfig(client, guild.id);
        const mapped = Object.values(current.channels || {}).filter((id) => guild.channels.cache.has(id)).length;
        if (mapped === 0) {
          const guildConfig = await getGuildConfig(client, guild.id);
          const { embed, row } = buildSetupOverview(guild, current, guildConfig);
          return InteractionHelper.safeEditReply(interaction, {
            content: 'No channels are mapped yet. Press "1. Apply mapping & save" first.',
            embeds: [embed],
            components: [row],
          });
        }
        const result = await configureGuildIntegration(client, guild, interaction.user.id);
        const embed = createEmbed({
          title: 'LUCA FX setup complete',
          description: 'Your server is now connected to the LUCA FX bot. You can run /setup again at any time; it will not create duplicates.',
          color: 'success',
          fields: [
            { name: 'Mapped channels', value: String(mapped), inline: true },
            { name: 'Mod log channel', value: result.modLog ? `<#${result.modLog.id}>` : 'Not found - set with /config modlog', inline: true },
            { name: 'Welcome channel', value: result.welcomeChannel ? `<#${result.welcomeChannel.id}>` : 'Not set - use /config welcome', inline: true },
            { name: 'Next steps', value: '1. /status to verify everything\n2. /automod view and /automod dryrun enabled:true for a safe test\n3. /schedule list to review automated posts\n4. /config knowledge rules to teach the AI your rules\n5. /ai test when GEMINI_API_KEY is set' },
          ],
        });
        return InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
      }

      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({ title: 'Unknown setup action', description: 'Run /setup again to reopen the wizard.', color: 'warning' })],
      });
    } catch (error) {
      logger.error(`[LUCA Setup] Button ${action} failed: ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({ title: 'Setup step failed', description: String(error.message).slice(0, 400), color: 'error' })],
      });
    }
  },
};
