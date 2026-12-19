import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { confirmPendingAiAction } from '../../../services/luca/ai.js';
import { EPHEMERAL } from '../../../commands/Luca/modules/lucaUi.js';

export default {
  name: 'luca_ai_confirm',
  async execute(interaction, client, args = []) {
    if (!interaction.guild) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const [pendingId, decision] = args;
    try {
      if (!pendingId || !['approve', 'deny'].includes(decision)) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Invalid confirmation', description: 'Run the /ai admin command again.', color: 'error' })] });
      }
      const approve = decision === 'approve';
      const result = await confirmPendingAiAction(client, interaction.guildId, pendingId, approve, interaction.member);
      if (!result.ok) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: approve ? 'Action not applied' : 'Action cancelled', description: result.error || result.text || 'This action is not available.', color: 'error' })] });
      }
      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({
          title: approve ? 'Admin action applied' : 'Admin action cancelled',
          description: String(result.text || (approve ? 'Done.' : 'Cancelled.')).slice(0, 4000),
          color: approve ? 'success' : 'info',
        })],
      });
    } catch (error) {
      logger.error(`[LUCA AI confirm] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Confirmation failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};
