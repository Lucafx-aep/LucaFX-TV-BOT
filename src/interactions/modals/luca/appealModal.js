import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { createEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { submitAppeal } from '../../../services/luca/automod.js';
import { EPHEMERAL } from '../../../commands/Luca/modules/lucaUi.js';

export default {
  name: 'luca_appeal_modal',
  async execute(interaction, client, args = []) {
    if (!interaction.guild) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    try {
      const reason = interaction.fields.getTextInputValue('reason');
      const caseId = args[0] || null;
      const result = await submitAppeal(client, interaction.guild, interaction.user, reason, caseId);
      if (result.duplicate) {
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({ title: 'Appeal already pending', description: `You already have a pending appeal (\`${result.appeal.id}\`).`, color: 'info' })],
        });
      }
      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({ title: 'Appeal submitted', description: `Appeal \`${result.appeal.id}\` was sent to staff${result.appeal.caseId ? ` for case #${result.appeal.caseId}` : ''}. You will get a DM when it is reviewed.`, color: 'success' })],
      });
    } catch (error) {
      logger.error(`[LUCA appeal modal] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Appeal failed', description: 'Could not submit the appeal right now.', color: 'error' })] });
    }
  },
};
