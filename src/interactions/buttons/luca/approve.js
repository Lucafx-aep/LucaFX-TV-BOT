import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { resolvePendingPost } from '../../../services/luca/scheduler.js';
import { getFeatureLabel } from '../../../config/luca.js';
import { EPHEMERAL } from '../../../commands/Luca/modules/lucaUi.js';

export default {
  name: 'luca_approve',
  async execute(interaction, client, args = []) {
    if (!interaction.guild) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const [pendingId, decision] = args;
    try {
      const approve = decision === 'approve';
      const result = await resolvePendingPost(client, interaction.guildId, pendingId, approve, interaction.member);
      if (!result.ok) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Could not resolve post', description: result.error || 'Unknown error', color: 'error' })] });
      }
      if (!approve) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Scheduled post skipped', description: `**${getFeatureLabel(result.featureKey || 'post')}** was not posted.`, color: 'info' })] });
      }
      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({ title: 'Scheduled post approved', description: `**${getFeatureLabel(result.featureKey || 'post')}** was posted in <#${result.channelId}>.`, color: 'success' })],
      });
    } catch (error) {
      logger.error(`[LUCA approve] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Approval failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};
