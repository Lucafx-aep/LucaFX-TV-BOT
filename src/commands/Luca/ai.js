import { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, updateLucaConfig } from '../../services/luca/store.js';
import { answerMemberQuestion, handleAdminRequest, resetAiRateLimits } from '../../services/luca/ai.js';
import { isGeminiConfigured, getGeminiPublicStatus, geminiGenerate, GeminiError } from '../../services/luca/gemini.js';
import { EPHEMERAL, denyIfNotAdmin, isAdminInteraction } from './modules/lucaUi.js';

async function reply(interaction, options) {
  return InteractionHelper.safeEditReply(interaction, options);
}

export default {
  data: new SlashCommandBuilder()
    .setName('ai')
    .setDescription('Talk to the LUCA FX AI assistant or manage AI settings')
    .addSubcommand((sub) => sub.setName('ask')
      .setDescription('Ask the LUCA FX assistant a question (private answer)')
      .addStringOption((o) => o.setName('question').setDescription('Your question').setRequired(true).setMaxLength(1500)))
    .addSubcommand((sub) => sub.setName('admin')
      .setDescription('Give an admin instruction in natural language (admin only)')
      .addStringOption((o) => o.setName('request').setDescription('Example: Create a new VIP role').setRequired(true).setMaxLength(1500)))
    .addSubcommand((sub) => sub.setName('status').setDescription('Show AI configuration and Gemini status'))
    .addSubcommand((sub) => sub.setName('settings')
      .setDescription('Enable or disable AI features (admin only)')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Master switch for AI'))
      .addBooleanOption((o) => o.setName('member_chat').setDescription('Let members talk to the AI'))
      .addBooleanOption((o) => o.setName('admin_actions').setDescription('Let admins give natural-language commands'))
      .addChannelOption((o) => o.setName('chat_channel').setDescription('Channel where the AI answers every message').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('model').setDescription('Gemini model override')))
    .addSubcommand((sub) => sub.setName('test').setDescription('Test the Gemini connection (admin only)'))
    .addSubcommand((sub) => sub.setName('reset_limits').setDescription('Reset AI rate limits (admin only)')),

  category: 'Luca',

  async execute(interaction, config, client) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const lucaConfig = await getLucaConfig(client, guild.id);

    try {
      if (sub === 'status') {
        const gemini = getGeminiPublicStatus();
        const ai = lucaConfig.ai;
        return reply(interaction, {
          embeds: [createEmbed({
            title: 'AI status',
            color: 'info',
            fields: [
              { name: 'Settings', value: `AI enabled: **${ai.enabled ? 'yes' : 'no'}**\nMember chat: **${ai.memberChatEnabled ? 'yes' : 'no'}**\nAdmin actions: **${ai.adminEnabled ? 'yes' : 'no'}**\nChat channel: ${ai.chatChannelId ? `<#${ai.chatChannelId}>` : 'mention/reply only'}`, inline: true },
              { name: 'Gemini', value: `API key: **${gemini.configured ? 'configured' : 'not set'}**\nModel: **${ai.model || gemini.model}**\nFallbacks: ${gemini.fallbacks.join(', ')}`, inline: true },
              { name: 'Limits', value: `Per user: ${ai.maxRequestsPerUserPerMinute}/min\nPer server: ${ai.maxRequestsPerGuildPerDay}/day\nTemperature: ${ai.temperature} | Max tokens: ${ai.maxOutputTokens}`, inline: false },
            ],
          })],
        });
      }

      if (sub === 'ask') {
        const question = interaction.options.getString('question', true);
        if (!lucaConfig.ai?.enabled || !lucaConfig.ai?.memberChatEnabled) {
          return reply(interaction, { embeds: [createEmbed({ title: 'AI is disabled', description: 'An administrator disabled the AI assistant for this server.', color: 'warning' })] });
        }
        const result = await answerMemberQuestion({ client, guild, member: interaction.member, question, config: lucaConfig });
        return reply(interaction, { embeds: [createEmbed({ title: result.ok ? 'LUCA FX Assistant' : 'Assistant unavailable', description: result.text.slice(0, 4000), color: result.ok ? 'primary' : 'warning' })] });
      }

      if (sub === 'admin') {
        if (!isAdminInteraction(interaction)) {
          return reply(interaction, { embeds: [createEmbed({ title: 'Permission needed', description: 'Only administrators can use /ai admin.', color: 'error' })] });
        }
        const text = interaction.options.getString('request', true);
        const result = await handleAdminRequest({ client, guild, member: interaction.member, text, config: lucaConfig });

        if (result.type === 'confirm') {
          const pending = result.pending;
          const embed = createEmbed({
            title: 'Confirm admin action',
            description: `${pending.aiReply ? `${pending.aiReply}\n\n` : ''}**Planned action:** ${pending.preview}\n\nNothing happens until you confirm. This confirmation expires in 15 minutes.`,
            color: 'warning',
            fields: [
              { name: 'Interpreted from', value: pending.originalText.slice(0, 300) || '(admin request)', inline: false },
              { name: 'Interpreted by', value: result.interpretedBy === 'gemini' ? 'Gemini (validated against the action whitelist)' : 'Built-in rules', inline: true },
              { name: 'Pending ID', value: pending.id, inline: true },
            ],
          });
          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`luca_ai_confirm:${pending.id}:approve`).setLabel('Confirm').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`luca_ai_confirm:${pending.id}:deny`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
          );
          return reply(interaction, { embeds: [embed], components: [row] });
        }

        return reply(interaction, { embeds: [createEmbed({ title: result.type === 'error' ? 'Could not run that' : 'Admin assistant', description: String(result.text).slice(0, 4000), color: result.type === 'error' ? 'warning' : 'primary' })] });
      }

      // Remaining subcommands are admin-only.
      if (await denyIfNotAdmin(interaction)) return;

      if (sub === 'settings') {
        const patch = {};
        const enabled = interaction.options.getBoolean('enabled');
        const memberChat = interaction.options.getBoolean('member_chat');
        const adminActions = interaction.options.getBoolean('admin_actions');
        const chatChannel = interaction.options.getChannel('chat_channel');
        const model = interaction.options.getString('model');
        if (enabled !== null) patch.enabled = enabled;
        if (memberChat !== null) patch.memberChatEnabled = memberChat;
        if (adminActions !== null) patch.adminEnabled = adminActions;
        if (chatChannel) patch.chatChannelId = chatChannel.id;
        if (model) patch.model = model.trim().slice(0, 80);
        await updateLucaConfig(client, guild.id, { ai: patch });
        return reply(interaction, { embeds: [createEmbed({ title: 'AI settings updated', description: `Saved:\n\`\`\`json\n${JSON.stringify(patch)}\n\`\`\``, color: 'success' })] });
      }

      if (sub === 'test') {
        if (!isGeminiConfigured()) {
          return reply(interaction, { embeds: [createEmbed({ title: 'Gemini is not configured', description: 'Add GEMINI_API_KEY to the host environment variables (Railway → Variables) and restart the bot.', color: 'warning' })] });
        }
        try {
          const { text, model } = await geminiGenerate({ lucaConfig, systemPrompt: 'You are a connection test. Reply with exactly: OK', prompt: 'Connection test. Reply with OK.', maxOutputTokens: 20, temperature: 0 });
          return reply(interaction, { embeds: [createEmbed({ title: 'Gemini connection OK', description: `Model **${model}** replied: \`${String(text).slice(0, 80)}\``, color: 'success' })] });
        } catch (error) {
          const detail = error instanceof GeminiError ? `${error.code}: ${error.message}` : error.message;
          return reply(interaction, { embeds: [createEmbed({ title: 'Gemini test failed', description: String(detail).slice(0, 500), color: 'error' })] });
        }
      }

      if (sub === 'reset_limits') {
        resetAiRateLimits();
        return reply(interaction, { embeds: [createEmbed({ title: 'AI limits reset', description: 'Per-minute rate limits were cleared. Daily server counters reset at midnight UTC.', color: 'success' })] });
      }

      return reply(interaction, { embeds: [createEmbed({ title: 'AI', description: 'Use /ai ask, /ai admin, /ai status or /ai settings.', color: 'info' })] });
    } catch (error) {
      logger.error(`[LUCA /ai] ${error.message}`);
      return reply(interaction, { embeds: [createEmbed({ title: 'AI command failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};

export { PermissionFlagsBits };
