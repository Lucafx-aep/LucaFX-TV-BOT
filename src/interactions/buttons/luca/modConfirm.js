import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { resolvePendingBan } from '../../../services/luca/automod.js';
import { EPHEMERAL } from '../../../commands/Luca/modules/lucaUi.js';

export default {
  name: 'luca_modconfirm',
  async execute(interaction, client, args = []) {
    if (!interaction.guild) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const [pendingId, decision] = args;
    try {
      const approve = decision === 'approve';
      const result = await resolvePendingBan(client, interaction.guildId, pendingId, approve, interaction.member);
      if (!result.ok) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Could not resolve pending ban', description: result.error || 'Unknown error', color: 'error' })] });
      }
      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({
          title: approve ? 'Ban confirmed' : 'Ban denied',
          description: approve ? `The member was banned. Case #${result.caseId ?? 'n/a'}.` : 'The automatic ban was denied. No action was taken.',
          color: approve ? 'error' : 'success',
        })],
      });
    } catch (error) {
      logger.error(`[LUCA modconfirm] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Confirmation failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};
