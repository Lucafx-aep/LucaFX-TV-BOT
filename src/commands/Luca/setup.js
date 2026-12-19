import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { getGuildConfig } from '../../services/config/guildConfig.js';
import { getLucaConfig } from '../../services/luca/store.js';
import { buildSetupOverview, denyIfNotAdmin, EPHEMERAL } from './modules/lucaUi.js';

export default {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Open the LUCA FX setup wizard: checks permissions, maps channels, saves config')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  category: 'Luca',

  async execute(interaction, config, client) {
    if (await denyIfNotAdmin(interaction)) return;
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;

    const guild = interaction.guild;
    const lucaConfig = await getLucaConfig(client, guild.id);
    const guildConfig = await getGuildConfig(client, guild.id);
    const { embed, row } = buildSetupOverview(guild, lucaConfig, guildConfig);

    await InteractionHelper.safeEditReply(interaction, { embeds: [embed], components: [row] });
  },
};
