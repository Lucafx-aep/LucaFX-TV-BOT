import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getGuildConfig, updateGuildConfig } from '../../services/config/guildConfig.js';
import { saveWelcomeConfig } from '../../utils/database.js';
import { DEFAULT_ROLES } from '../../config/luca.js';
import {
  getLucaConfig, updateLucaConfig, resetLucaConfig, lucaKey,
} from '../../services/luca/store.js';
import { isValidTimeZone, parseHHMM } from '../../services/luca/scheduler.js';
import { isTextChannel, isVoiceChannel } from '../../services/luca/channels.js';
import {
  EPHEMERAL, denyIfNotAdmin, buildConfigOverview, updateFeatureConfig, featureChoices, findModLogChannel,
} from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('View and change LUCA FX server settings')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName('view').setDescription('Show the full LUCA FX configuration overview'))
    .addSubcommand((sub) => sub.setName('feature')
      .setDescription('Change an automation feature (enable, channel, time, frequency, approval)')
      .addStringOption((o) => o.setName('feature').setDescription('Automation feature').setRequired(true).addChoices(...featureChoices()))
      .addBooleanOption((o) => o.setName('enabled').setDescription('Turn this feature on or off'))
      .addChannelOption((o) => o.setName('channel').setDescription('Destination text channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption((o) => o.setName('time').setDescription('Posting time HH:MM (24h), example 18:30'))
      .addStringOption((o) => o.setName('frequency').setDescription('How often it posts').addChoices(
        { name: 'Daily', value: 'daily' }, { name: 'Weekly', value: 'weekly' }, { name: 'Every N days', value: 'interval' },
      ))
      .addIntegerOption((o) => o.setName('interval_days').setDescription('For "Every N days": number of days (1-30)').setMinValue(1).setMaxValue(30))
      .addStringOption((o) => o.setName('days').setDescription('For weekly: weekdays 0-6 separated by commas (0=Sunday)'))
      .addBooleanOption((o) => o.setName('require_approval').setDescription('Require staff approval before posting'))
      .addStringOption((o) => o.setName('timezone').setDescription('IANA timezone for this feature, example Africa/Addis_Ababa'))
      .addStringOption((o) => o.setName('quiet_start').setDescription('Quiet hours start HH:MM (empty string clears)'))
      .addStringOption((o) => o.setName('quiet_end').setDescription('Quiet hours end HH:MM (empty string clears)')))
    .addSubcommand((sub) => sub.setName('channel')
      .setDescription('Set the destination channel for a feature')
      .addStringOption((o) => o.setName('feature').setDescription('Automation feature').setRequired(true).addChoices(...featureChoices()))
      .addChannelOption((o) => o.setName('channel').setDescription('Destination channel').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((sub) => sub.setName('timezone')
      .setDescription('Set the server timezone for all schedules')
      .addStringOption((o) => o.setName('timezone').setDescription('IANA timezone, example Africa/Addis_Ababa').setRequired(true)))
    .addSubcommand((sub) => sub.setName('modlog')
      .setDescription('Set the staff-only moderation log channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Staff-only channel for moderation logs').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((sub) => sub.setName('welcome')
      .setDescription('Configure welcome messages and the join auto-role')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Turn welcome messages on or off'))
      .addChannelOption((o) => o.setName('channel').setDescription('Welcome channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption((o) => o.setName('message').setDescription('Welcome text. Placeholders: {user} {server} {memberCount}'))
      .addRoleOption((o) => o.setName('auto_role').setDescription('Role given to new members')))
    .addSubcommand((sub) => sub.setName('role')
      .setDescription('Map or create a LUCA role (member, verified, vip, staff, moderator)')
      .addStringOption((o) => o.setName('key').setDescription('Role purpose').setRequired(true).addChoices(...DEFAULT_ROLES.map((r) => ({ name: `${r.name} (${r.key})`, value: r.key }))))
      .addRoleOption((o) => o.setName('role').setDescription('Existing role to map. Leave empty to create it safely.')))
    .addSubcommand((sub) => sub.setName('ai')
      .setDescription('Configure the Gemini AI assistant')
      .addBooleanOption((o) => o.setName('enabled').setDescription('Master switch for AI features'))
      .addBooleanOption((o) => o.setName('member_chat').setDescription('Allow members to talk to the AI'))
      .addBooleanOption((o) => o.setName('admin_actions').setDescription('Allow admins to give natural-language commands'))
      .addChannelOption((o) => o.setName('chat_channel').setDescription('Channel where the AI answers every message').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('model').setDescription('Gemini model name override, example gemini-2.5-flash'))
      .addStringOption((o) => o.setName('system_prompt').setDescription('Extra instructions for the AI assistant')))
    .addSubcommandGroup((group) => group.setName('knowledge')
      .setDescription('Manage what the AI knows about LUCA FX')
      .addSubcommand((sub) => sub.setName('rules').setDescription('Save server rules text for the AI').addStringOption((o) => o.setName('text').setDescription('Rules text').setRequired(true)))
      .addSubcommand((sub) => sub.setName('faq')
        .setDescription('Add or replace an FAQ entry')
        .addStringOption((o) => o.setName('question').setDescription('Question').setRequired(true))
        .addStringOption((o) => o.setName('answer').setDescription('Answer').setRequired(true)))
      .addSubcommand((sub) => sub.setName('lucafx').setDescription('Save information about LUCA FX apps and website').addStringOption((o) => o.setName('text').setDescription('LUCA FX info').setRequired(true)))
      .addSubcommand((sub) => sub.setName('tutorial')
        .setDescription('Add a tutorial for the Tutorial Hub feature')
        .addStringOption((o) => o.setName('title').setDescription('Tutorial title').setRequired(true))
        .addStringOption((o) => o.setName('content').setDescription('Short tutorial summary').setRequired(true))
        .addStringOption((o) => o.setName('url').setDescription('Optional link')))
      .addSubcommand((sub) => sub.setName('list').setDescription('Show the saved AI knowledge base'))
      .addSubcommand((sub) => sub.setName('clear').setDescription('Clear all AI knowledge text')))
    .addSubcommand((sub) => sub.setName('reset').setDescription('Reset ALL LUCA FX settings for this server (asks for confirm:true)')
      .addBooleanOption((o) => o.setName('confirm').setDescription('Set to true to confirm the reset').setRequired(true))),

  category: 'Luca',

  async execute(interaction, config, client) {
    if (await denyIfNotAdmin(interaction)) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;

    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand(false);
    const group = interaction.options.getSubcommandGroup(false);

    try {
      if (group === 'knowledge') {
        return await handleKnowledge(interaction, client, guild, sub);
      }

      switch (sub) {
        case 'view': {
          const lucaConfig = await getLucaConfig(client, guild.id);
          const guildConfig = await getGuildConfig(client, guild.id);
          return await InteractionHelper.safeEditReply(interaction, { embeds: [buildConfigOverview(guild, lucaConfig, guildConfig)] });
        }
        case 'feature': {
          const featureKey = interaction.options.getString('feature', true);
          const input = {
            enabled: interaction.options.getBoolean('enabled'),
            channelId: interaction.options.getChannel('channel')?.id || null,
            time: interaction.options.getString('time'),
            frequency: interaction.options.getString('frequency'),
            intervalDays: interaction.options.getInteger('interval_days'),
            days: interaction.options.getString('days'),
            requireApproval: interaction.options.getBoolean('require_approval'),
            timezone: interaction.options.getString('timezone'),
            quietStart: interaction.options.getString('quiet_start'),
            quietEnd: interaction.options.getString('quiet_end'),
          };
          const result = await updateFeatureConfig(client, guild.id, featureKey, input);
          if (!result.ok) return await reply(interaction, 'Configuration not changed', result.error, 'error');
          return await reply(interaction, 'Feature updated', `Saved changes for **${featureKey}**:\n\`\`\`json\n${JSON.stringify(result.patch)}\n\`\`\`\nUse /config view to see all settings.`, 'success');
        }
        case 'channel': {
          const featureKey = interaction.options.getString('feature', true);
          const channel = interaction.options.getChannel('channel', true);
          const result = await updateFeatureConfig(client, guild.id, featureKey, { channelId: channel.id });
          if (!result.ok) return await reply(interaction, 'Configuration not changed', result.error, 'error');
          return await reply(interaction, 'Destination updated', `**${featureKey}** will now post in <#${channel.id}>.`, 'success');
        }
        case 'timezone': {
          const timezone = interaction.options.getString('timezone', true).trim();
          if (!isValidTimeZone(timezone)) return await reply(interaction, 'Invalid timezone', `\`${timezone}\` is not a valid IANA timezone. Example: Africa/Addis_Ababa`, 'error');
          await updateLucaConfig(client, guild.id, { timezone });
          return await reply(interaction, 'Timezone updated', `Server schedule timezone is now **${timezone}**.`, 'success');
        }
        case 'modlog': {
          const channel = interaction.options.getChannel('channel', true);
          const guildConfig = await getGuildConfig(client, guild.id);
          await updateLucaConfig(client, guild.id, { moderation: { logChannelId: channel.id } });
          await updateGuildConfig(client, guild.id, {
            logging: { ...(guildConfig.logging || {}), enabled: true, channels: { ...(guildConfig.logging?.channels || {}), audit: channel.id } },
            logChannelId: channel.id,
          });
          return await reply(interaction, 'Moderation log set', `Moderation actions and AutoMod alerts will be logged in <#${channel.id}>. Make sure only staff can view it.`, 'success');
        }
        case 'welcome': {
          const lucaConfig = await getLucaConfig(client, guild.id);
          const patch = {};
          const enabled = interaction.options.getBoolean('enabled');
          const channel = interaction.options.getChannel('channel');
          const message = interaction.options.getString('message');
          const autoRole = interaction.options.getRole('auto_role');
          if (enabled !== null) patch.enabled = enabled;
          if (channel) patch.channelId = channel.id;
          if (message) patch.message = message.slice(0, 1000);
          if (autoRole) patch.autoRoleId = autoRole.id;
          const updated = await updateLucaConfig(client, guild.id, { welcome: patch, ...(autoRole ? { autoRoleId: autoRole.id } : {}) });
          const channelId = updated.welcome.channelId || lucaConfig.channels.welcome || null;
          const messageText = String(updated.welcome.message)
            .replace('{rulesChannel}', updated.channels['server-rules'] || updated.channels['rules-and-faq'] || '')
            .replace('{introChannel}', updated.channels['introduction-corner'] || updated.channels['introductions'] || '');
          await saveWelcomeConfig(client, guild.id, {
            enabled: Boolean(updated.welcome.enabled && channelId),
            channelId,
            welcomeMessage: messageText,
            roleIds: [updated.welcome.autoRoleId || updated.roles.member].filter(Boolean),
          });
          return await reply(interaction, 'Welcome updated', `Welcome messages: **${updated.welcome.enabled ? 'on' : 'off'}**\nChannel: ${channelId ? `<#${channelId}>` : 'not set'}\nAuto role: ${updated.welcome.autoRoleId ? `<@&${updated.welcome.autoRoleId}>` : 'none'}`, 'success');
        }
        case 'role': {
          const key = interaction.options.getString('key', true);
          const role = interaction.options.getRole('role');
          const lucaConfig = await getLucaConfig(client, guild.id);
          if (role) {
            await updateLucaConfig(client, guild.id, { roles: { [key]: role.id } });
            return await reply(interaction, 'Role mapped', `**${key}** is now mapped to <@&${role.id}>.`, 'success');
          }
          const def = DEFAULT_ROLES.find((r) => r.key === key);
          const existing = guild.roles.cache.find((r) => r.name.toLowerCase() === def.name.toLowerCase());
          if (existing) {
            await updateLucaConfig(client, guild.id, { roles: { [key]: existing.id } });
            return await reply(interaction, 'Role already exists', `<@&${existing.id}> already exists and is now mapped to **${key}**. No duplicate was created.`, 'info');
          }
          if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
            return await reply(interaction, 'Missing permission', 'I need the Manage Roles permission to create roles.', 'error');
          }
          const { PermissionsBitField } = await import('discord.js');
          const perms = new PermissionsBitField();
          for (const permName of def.permissions || []) {
            if (permName !== 'Administrator' && PermissionFlagsBits[permName]) perms.add(PermissionFlagsBits[permName]);
          }
          const created = await guild.roles.create({ name: def.name, color: def.color || null, hoist: def.hoist, mentionable: def.mentionable, permissions: perms, reason: `LUCA FX role setup by ${interaction.user.tag}` });
          await updateLucaConfig(client, guild.id, { roles: { [key]: created.id } });
          return await reply(interaction, 'Role created', `Created <@&${created.id}> and mapped it to **${key}**.${key === 'moderator' ? '' : ''}`, 'success');
        }
        case 'ai': {
          const patch = {};
          const enabled = interaction.options.getBoolean('enabled');
          const memberChat = interaction.options.getBoolean('member_chat');
          const adminActions = interaction.options.getBoolean('admin_actions');
          const chatChannel = interaction.options.getChannel('chat_channel');
          const model = interaction.options.getString('model');
          const systemPrompt = interaction.options.getString('system_prompt');
          if (enabled !== null) patch.enabled = enabled;
          if (memberChat !== null) patch.memberChatEnabled = memberChat;
          if (adminActions !== null) patch.adminEnabled = adminActions;
          if (chatChannel) patch.chatChannelId = chatChannel.id;
          if (model) patch.model = model.trim().slice(0, 80);
          if (systemPrompt) patch.systemPrompt = systemPrompt.slice(0, 4000);
          await updateLucaConfig(client, guild.id, { ai: patch });
          return await reply(interaction, 'AI settings updated', `Saved:\n\`\`\`json\n${JSON.stringify(patch)}\n\`\`\`\nGemini API key is read from the GEMINI_API_KEY environment variable.`, 'success');
        }
        case 'reset': {
          const confirm = interaction.options.getBoolean('confirm', true);
          if (!confirm) return await reply(interaction, 'Reset cancelled', 'Set confirm:true to reset all LUCA FX settings.', 'info');
          await resetLucaConfig(client, guild.id);
          return await reply(interaction, 'Settings reset', 'All LUCA FX settings for this server were reset to defaults. Run /setup again to remap channels.', 'warning');
        }
        default:
          return await reply(interaction, 'Unknown subcommand', 'Use /config view.', 'error');
      }
    } catch (error) {
      logger.error(`[LUCA /config] ${error.message}`);
      return await InteractionHelper.safeEditReply(interaction, {
        embeds: [createEmbed({ title: 'Configuration failed', description: `Error: ${String(error.message).slice(0, 300)}`, color: 'error' })],
      });
    }
  },
};

async function reply(interaction, title, description, color) {
  return InteractionHelper.safeEditReply(interaction, {
    embeds: [createEmbed({ title, description: String(description).slice(0, 4000), color })],
  });
}

async function handleKnowledge(interaction, client, guild, sub) {
  const lucaConfig = await getLucaConfig(client, guild.id);
  const knowledge = { ...(lucaConfig.ai.knowledge || {}) };

  if (sub === 'rules') {
    knowledge.rules = interaction.options.getString('text', true).slice(0, 6000);
    await updateLucaConfig(client, guild.id, { ai: { knowledge } });
    return reply(interaction, 'Rules saved', 'The AI now uses this rules text when explaining server rules.', 'success');
  }
  if (sub === 'faq') {
    const question = interaction.options.getString('question', true).slice(0, 300);
    const answer = interaction.options.getString('answer', true).slice(0, 1200);
    const list = Array.isArray(knowledge.faq) ? [...knowledge.faq] : [];
    const index = list.findIndex((item) => String(item.question).toLowerCase() === question.toLowerCase());
    if (index >= 0) list[index] = { question, answer };
    else list.push({ question, answer });
    knowledge.faq = list.slice(-100);
    await updateLucaConfig(client, guild.id, { ai: { knowledge } });
    return reply(interaction, 'FAQ saved', `Saved ${knowledge.faq.length} FAQ entr${knowledge.faq.length === 1 ? 'y' : 'ies'}.`, 'success');
  }
  if (sub === 'lucafx') {
    knowledge.lucafx = interaction.options.getString('text', true).slice(0, 4000);
    await updateLucaConfig(client, guild.id, { ai: { knowledge } });
    return reply(interaction, 'LUCA FX info saved', 'The AI will use this text for LUCA FX apps and website questions.', 'success');
  }
  if (sub === 'tutorial') {
    const list = Array.isArray(knowledge.tutorials) ? [...knowledge.tutorials] : [];
    list.push({
      title: interaction.options.getString('title', true).slice(0, 160),
      content: interaction.options.getString('content', true).slice(0, 1200),
      url: interaction.options.getString('url') || null,
    });
    knowledge.tutorials = list.slice(-50);
    await updateLucaConfig(client, guild.id, { ai: { knowledge } });
    return reply(interaction, 'Tutorial saved', 'Tutorial added to the knowledge base. Enable the tutorial_share feature to post them automatically.', 'success');
  }
  if (sub === 'list') {
    const lines = [
      `Rules text: ${knowledge.rules ? `${knowledge.rules.length} characters` : 'empty'}`,
      `LUCA FX info: ${knowledge.lucafx ? `${knowledge.lucafx.length} characters` : 'empty'}`,
      `FAQ entries: ${Array.isArray(knowledge.faq) ? knowledge.faq.length : 0}`,
      `Tutorials: ${Array.isArray(knowledge.tutorials) ? knowledge.tutorials.length : 0}`,
    ];
    if (Array.isArray(knowledge.faq) && knowledge.faq.length > 0) {
      lines.push('', 'FAQ questions:', ...knowledge.faq.slice(-10).map((item) => `- ${String(item.question).slice(0, 80)}`));
    }
    if (Array.isArray(knowledge.tutorials) && knowledge.tutorials.length > 0) {
      lines.push('', 'Tutorials:', ...knowledge.tutorials.slice(-10).map((item) => `- ${String(item.title).slice(0, 80)}`));
    }
    return reply(interaction, 'AI knowledge base', lines.join('\n'), 'info');
  }
  if (sub === 'clear') {
    await updateLucaConfig(client, guild.id, { ai: { knowledge: { rules: '', faq: [], lucafx: '', tutorials: [], bannedTopics: [] } } });
    return reply(interaction, 'Knowledge cleared', 'All custom AI knowledge was removed. The AI still sees live channels.', 'warning');
  }
  return reply(interaction, 'Unknown knowledge command', 'Use /config knowledge list.', 'error');
}
