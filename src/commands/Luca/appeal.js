import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { submitAppeal } from '../../services/luca/automod.js';
import { EPHEMERAL } from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('appeal')
    .setDescription('Appeal a warning, timeout, kick or ban issued in LUCA FX')
    .addStringOption((o) => o.setName('reason').setDescription('Explain why the action should be reviewed').setRequired(true).setMaxLength(1200))
    .addStringOption((o) => o.setName('case_id').setDescription('Optional moderation case number').setMaxLength(20)),

  category: 'Luca',

  async execute(interaction, config, client) {
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    try {
      const reason = interaction.options.getString('reason', true);
      const caseId = interaction.options.getString('case_id') || null;
      const result = await submitAppeal(client, interaction.guild, interaction.user, reason, caseId);
      if (result.duplicate) {
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({ title: 'Appeal already pending', description: `You already have a pending appeal (\`${result.appeal.id}\`). Staff will review it soon.`, color: 'info' })],
        });
      }
      return InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({
          title: 'Appeal submitted',
          description: `Your appeal \`${result.appeal.id}\` was sent to the LUCA FX staff team. You will get a DM when it is reviewed. Do not send duplicate appeals.`,
          color: 'success',
        })],
      });
    } catch (error) {
      logger.error(`[LUCA /appeal] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Appeal failed', description: 'Could not submit your appeal right now. Please contact staff directly.', color: 'error' })] });
    }
  },
};
