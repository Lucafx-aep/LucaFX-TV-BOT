import {
  ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
} from 'discord.js';

export default {
  name: 'luca_appeal',
  async execute(interaction, client, args = []) {
    const [action, caseId] = args;
    if (action !== 'start') return;
    const modal = new ModalBuilder()
      .setCustomId(`luca_appeal_modal:${String(caseId || '').replace(/[^\w-]/g, '').slice(0, 30)}`)
      .setTitle('Appeal a moderation action');
    const reason = new TextInputBuilder()
      .setCustomId('reason')
      .setLabel('Why should staff review this action?')
      .setStyle(TextInputStyle.Paragraph)
      .setMaxLength(1000)
      .setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(reason));
    await interaction.showModal(modal).catch(() => {});
  },
};
