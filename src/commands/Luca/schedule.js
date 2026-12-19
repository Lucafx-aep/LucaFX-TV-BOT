import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, updateLucaConfig, getHistory, appendHistory, getJobState, saveJobState } from '../../services/luca/store.js';
import { resolveFeatureChannel, buildServerSnapshot } from '../../services/luca/channels.js';
import { generateFeatureContent, featureScheduleText } from '../../services/luca/engagement.js';
import { getLocalParts, isValidTimeZone, getSchedulerStatus } from '../../services/luca/scheduler.js';
import { isGeminiConfigured } from '../../services/luca/gemini.js';
import { isTmdbConfigured } from '../../services/luca/media.js';
import { FEATURE_DEFINITIONS, getFeatureLabel } from '../../config/luca.js';
import {
  EPHEMERAL, denyIfNotAdmin, updateFeatureConfig, featureChoices,
} from './modules/lucaUi.js';

function currentSlotKey(feature, timezone, now = Date.now()) {
  const local = getLocalParts(new Date(now), feature.timezone || timezone || 'Africa/Addis_Ababa');
  if (feature.frequency === 'weekly') return `${local.dateKey}-w${local.weekday}`;
  if (feature.frequency === 'interval') return `${local.dateKey}-i${Math.max(1, Number(feature.intervalDays || 1))}`;
  return local.dateKey;
}

async function reply(interaction, title, description, color = 'info') {
  return InteractionHelper.safeEditReply(interaction, {
    embeds: [createEmbed({ title, description: String(description).slice(0, 4000), color })],
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('schedule')
    .setDescription('Manage LUCA FX scheduled posts and community automation')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName('list').setDescription('List all automation features with channel, frequency and next state'))
    .addSubcommand((sub) => sub.setName('set')
      .setDescription('Change an automation feature schedule or destination')
      .addStringOption((o) => o.setName('feature').setDescription('Automation feature').setRequired(true).addChoices(...featureChoices()))
      .addBooleanOption((o) => o.setName('enabled').setDescription('Turn feature on or off'))
      .addChannelOption((o) => o.setName('channel').setDescription('Destination text channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption((o) => o.setName('time').setDescription('Posting time HH:MM (24h)'))
      .addStringOption((o) => o.setName('frequency').setDescription('How often it posts').addChoices(
        { name: 'Daily', value: 'daily' }, { name: 'Weekly', value: 'weekly' }, { name: 'Every N days', value: 'interval' },
      ))
      .addIntegerOption((o) => o.setName('interval_days').setDescription('For "Every N days": days between posts (1-30)').setMinValue(1).setMaxValue(30))
      .addStringOption((o) => o.setName('days').setDescription('For weekly: weekdays 0-6 separated by commas (0=Sunday)'))
      .addBooleanOption((o) => o.setName('require_approval').setDescription('Require staff approval before posting'))
      .addStringOption((o) => o.setName('timezone').setDescription('IANA timezone for this feature')))
    .addSubcommand((sub) => sub.setName('preview')
      .setDescription('Generate a preview of the next post without sending it')
      .addStringOption((o) => o.setName('feature').setDescription('Automation feature').setRequired(true).addChoices(...featureChoices())))
    .addSubcommand((sub) => sub.setName('run_now')
      .setDescription('Generate and post a feature now (uses the configured channel)')
      .addStringOption((o) => o.setName('feature').setDescription('Automation feature').setRequired(true).addChoices(...featureChoices())))
    .addSubcommand((sub) => sub.setName('timezone')
      .setDescription('Set the server timezone for all schedules')
      .addStringOption((o) => o.setName('timezone').setDescription('IANA timezone, example Africa/Addis_Ababa').setRequired(true))),

  category: 'Luca',

  async execute(interaction, config, client) {
    if (await denyIfNotAdmin(interaction)) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();

    try {
      const lucaConfig = await getLucaConfig(client, guild.id);

      if (sub === 'list') {
        const jobState = await getJobState(client, guild.id);
        const history = await getHistory(client, guild.id);
        const lines = Object.entries(lucaConfig.features || {}).map(([key, feature]) => {
          const channel = resolveFeatureChannel(guild, lucaConfig, key);
          const state = jobState[key];
          const lastPost = [...history].reverse().find((h) => h.feature === key && h.posted);
          return `${feature.enabled ? 'ON ' : 'OFF'} **${getFeatureLabel(key)}** (\`${key}\`)\n  channel: ${channel ? `<#${channel.id}>` : 'NOT MAPPED'} | ${featureScheduleText(feature)}${feature.timezone ? ` | tz ${feature.timezone}` : ''}${feature.requireApproval ? ' | needs approval' : ''}\n  last: ${lastPost ? `<t:${Math.floor(lastPost.at / 1000)}:R>` : 'never'} | state: ${state?.status || 'idle'}`;
        });
        const scheduler = getSchedulerStatus();
        const header = `Timezone: **${lucaConfig.timezone}** | Scheduler: **${scheduler.running ? 'running' : 'stopped'}** | Gemini: ${isGeminiConfigured() ? 'ready' : 'not set'} | TMDb: ${isTmdbConfigured() ? 'ready' : 'not set'}\n`;
        const text = header + '\n' + lines.join('\n\n');
        // Split long output into multiple fields to fit embed limits.
        const chunks = [];
        let rest = text;
        while (rest.length > 0 && chunks.length < 4) {
          chunks.push(rest.slice(0, 3900));
          rest = rest.slice(3900);
        }
        return InteractionHelper.safeEditReply(interaction, {
          embeds: chunks.map((chunk, index) => createEmbed({ title: index === 0 ? 'Automation schedule' : 'Automation schedule (cont.)', description: chunk, color: 'info' })),
        });
      }

      if (sub === 'set') {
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
        };
        const result = await updateFeatureConfig(client, guild.id, featureKey, input);
        if (!result.ok) return reply(interaction, 'Schedule not changed', result.error, 'error');
        const feature = result.config.features[featureKey];
        const channel = resolveFeatureChannel(guild, result.config, featureKey);
        return reply(interaction, 'Schedule updated', `**${getFeatureLabel(featureKey)}**\nEnabled: **${feature.enabled ? 'yes' : 'no'}**\nChannel: ${channel ? `<#${channel.id}>` : 'NOT MAPPED'}\nSchedule: ${featureScheduleText(feature)}\nApproval required: **${feature.requireApproval ? 'yes' : 'no'}**`, 'success');
      }

      if (sub === 'timezone') {
        const timezone = interaction.options.getString('timezone', true).trim();
        if (!isValidTimeZone(timezone)) return reply(interaction, 'Invalid timezone', `\`${timezone}\` is not a valid IANA timezone. Example: Africa/Addis_Ababa`, 'error');
        await updateLucaConfig(client, guild.id, { timezone });
        return reply(interaction, 'Timezone updated', `All schedules now use **${timezone}**.`, 'success');
      }

      if (sub === 'preview' || sub === 'run_now') {
        const featureKey = interaction.options.getString('feature', true);
        const feature = lucaConfig.features[featureKey];
        const channel = resolveFeatureChannel(guild, lucaConfig, featureKey);
        if (!channel) {
          return reply(interaction, 'No destination channel', `**${getFeatureLabel(featureKey)}** has no mapped channel. Run /setup or use /schedule set channel.`, 'error');
        }
        const history = await getHistory(client, guild.id);
        const content = await generateFeatureContent({ client, guild, config: lucaConfig, featureKey, slotKey: 'manual', history, feature });
        if (!content) {
          return reply(interaction, 'Nothing to post', `No content could be generated for **${getFeatureLabel(featureKey)}** right now. For trailers and events this usually means there is nothing new or no TMDB_API_KEY is set.`, 'info');
        }
        const embedPreview = content.payload.embeds?.[0]
          ? (typeof content.payload.embeds[0].toJSON === 'function' ? content.payload.embeds[0].toJSON() : content.payload.embeds[0])
          : null;

        if (sub === 'preview') {
          return InteractionHelper.safeEditReply(interaction, {
            content: `Preview for **${getFeatureLabel(featureKey)}** -> <#${channel.id}> (dedupe key \`${content.dedupeKey}\`). Nothing was posted.`,
            embeds: embedPreview ? [embedPreview] : [],
          });
        }

        if (lucaConfig.moderation?.dryRun || process.env.LUCA_DRY_RUN === 'true') {
          return reply(interaction, 'Dry run is ON', `Dry run is enabled, so nothing was posted. Preview: ${content.summary}\nUse /automod dryrun enabled:false to post for real.`, 'warning');
        }
        if (feature.requireApproval) {
          return reply(interaction, 'Approval required', `**${getFeatureLabel(featureKey)}** has approval mode enabled. The next scheduled run will send an approval request to staff. Disable approval with /schedule set require_approval:false to post directly.`, 'info');
        }
        const message = await channel.send(content.payload);
        await appendHistory(client, guild.id, {
          feature: featureKey, dedupeKey: content.dedupeKey, slotKey: `manual:${message.id}`, channelId: channel.id, messageId: message.id, posted: true, manual: true, by: interaction.user.id, summary: content.summary,
        });
        try {
          const jobState = await getJobState(client, guild.id);
          jobState[featureKey] = { slot: currentSlotKey(feature, lucaConfig.timezone), status: 'posted_manual', channelId: channel.id, messageId: message.id, at: Date.now() };
          await saveJobState(client, guild.id, jobState);
        } catch (error) {
          logger.debug(`[LUCA /schedule] Job state update skipped: ${error.message}`);
        }
        return reply(interaction, 'Posted', `**${getFeatureLabel(featureKey)}** posted in <#${channel.id}>: ${content.summary}`, 'success');
      }

      return reply(interaction, 'Unknown subcommand', 'Use /schedule list.', 'error');
    } catch (error) {
      logger.error(`[LUCA /schedule] ${error.message}`);
      return reply(interaction, 'Schedule command failed', error.message, 'error');
    }
  },
};
