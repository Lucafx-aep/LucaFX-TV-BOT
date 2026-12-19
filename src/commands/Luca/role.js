import { SlashCommandBuilder, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { isAdminMember } from '../../services/luca/permissions.js';
import { getLucaConfig } from '../../services/luca/store.js';
import { EPHEMERAL } from './modules/lucaUi.js';

const PRESETS = {
  none: [],
  staff: ['ManageMessages', 'ModerateMembers', 'ViewAuditLog', 'ReadMessageHistory'],
  moderator: ['ManageMessages', 'ModerateMembers', 'KickMembers', 'BanMembers', 'ViewAuditLog', 'ManageNicknames', 'ReadMessageHistory'],
};

async function reply(interaction, title, description, color = 'info') {
  return InteractionHelper.safeEditReply(interaction, {
    embeds: [createEmbed({ title, description: String(description).slice(0, 4000), color })],
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('role')
    .setDescription('Create roles and assign or remove roles safely')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((sub) => sub.setName('add')
      .setDescription('Give a role to a member')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role to add').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason for the audit log').setMaxLength(200)))
    .addSubcommand((sub) => sub.setName('remove')
      .setDescription('Remove a role from a member')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role to remove').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Reason for the audit log').setMaxLength(200)))
    .addSubcommand((sub) => sub.setName('create')
      .setDescription('Create a role safely (admin only, never Administrator)')
      .addStringOption((o) => o.setName('name').setDescription('Role name').setRequired(true).setMaxLength(90))
      .addStringOption((o) => o.setName('preset').setDescription('Permission preset (default: none)').addChoices(
        { name: 'No permissions', value: 'none' }, { name: 'Staff', value: 'staff' }, { name: 'Moderator', value: 'moderator' },
      ))
      .addStringOption((o) => o.setName('color').setDescription('Hex color, example #EB459E').setMaxLength(7))
      .addBooleanOption((o) => o.setName('hoist').setDescription('Show separately in the member list'))
      .addBooleanOption((o) => o.setName('mentionable').setDescription('Allow members to mention this role')))
    .addSubcommand((sub) => sub.setName('delete')
      .setDescription('Delete a role (admin only)')
      .addRoleOption((o) => o.setName('role').setDescription('Role to delete').setRequired(true)))
    .addSubcommand((sub) => sub.setName('list').setDescription('List server roles')),

  category: 'Luca',

  async execute(interaction, config, client) {
    const deferred = await InteractionHelper.safeDefer(interaction, EPHEMERAL);
    if (!deferred) return;
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();

    try {
      if (sub === 'list') {
        const roles = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position).slice(0, 40);
        const embed = createEmbed({
          title: 'Server roles',
          description: 'Roles from highest to lowest.',
          color: 'info',
          fields: roles.map((role) => ({
            name: `${role.name}`.slice(0, 256),
            value: `ID: ${role.id} | Members: ${role.members?.size ?? 0} | Position: ${role.position}${role.managed ? ' | managed' : ''}`.slice(0, 1024),
          })),
        });
        return InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
      }

      if (sub === 'add' || sub === 'remove') {
        if (!isAdminMember(interaction.member) && !interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageRoles)) {
          return reply(interaction, 'Permission needed', 'You need Manage Roles.', 'error');
        }
        const user = interaction.options.getUser('user', true);
        const role = interaction.options.getRole('role', true);
        const reason = interaction.options.getString('reason') || `Role ${sub} by ${interaction.user.tag}`;
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (!member) return reply(interaction, 'Member not found', 'That user is not in this server.', 'error');
        if (role.id === guild.id || role.managed) return reply(interaction, 'Role cannot be changed', 'I cannot assign or remove @everyone or a managed/integration role.', 'error');
        const botMember = guild.members.me;
        if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) return reply(interaction, 'Missing permission', 'I need the Manage Roles permission.', 'error');
        if (role.position >= botMember.roles.highest.position) return reply(interaction, 'Role too high', 'That role is at or above my highest role, so I cannot manage it.', 'error');
        if (!isAdminMember(interaction.member) && role.position >= interaction.member.roles.highest.position) {
          return reply(interaction, 'Role too high', 'You cannot manage a role that is at or above your highest role.', 'error');
        }

        if (sub === 'add') {
          if (member.roles.cache.has(role.id)) return reply(interaction, 'Already assigned', `<@${member.id}> already has <@&${role.id}>.`, 'info');
          await member.roles.add(role, reason);
          const lucaConfig = await getLucaConfig(client, guild.id);
          const key = Object.entries(lucaConfig.roles || {}).find(([, id]) => id === role.id)?.[0];
          if (key === 'vip' || key === 'moderator' || key === 'staff') {
            await reply(interaction, 'Role assigned', `<@&${role.id}> given to <@${member.id}>. ${key === 'vip' ? 'They can now see VIP channels.' : ''}`, 'success');
          } else {
            await reply(interaction, 'Role assigned', `<@&${role.id}> given to <@${member.id}>.`, 'success');
          }
          return;
        }
        if (!member.roles.cache.has(role.id)) return reply(interaction, 'Not assigned', `<@${member.id}> does not have <@&${role.id}>.`, 'info');
        await member.roles.remove(role, reason);
        return reply(interaction, 'Role removed', `<@&${role.id}> removed from <@${member.id}>.`, 'success');
      }

      if (sub === 'create') {
        if (!isAdminMember(interaction.member)) return reply(interaction, 'Admin only', 'Only administrators can create roles with /role create.', 'error');
        if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) return reply(interaction, 'Missing permission', 'I need the Manage Roles permission to create roles.', 'error');
        const name = interaction.options.getString('name', true).trim();
        if (/^@?everyone$/i.test(name)) return reply(interaction, 'Invalid name', 'You cannot create a role named everyone.', 'error');
        const existing = guild.roles.cache.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (existing) return reply(interaction, 'Role already exists', `<@&${existing.id}> already exists. No duplicate was created.`, 'info');
        const preset = interaction.options.getString('preset') || 'none';
        const color = interaction.options.getString('color') || null;
        if (color && !/^#[0-9a-fA-F]{6}$/.test(color) && !/^[0-9a-fA-F]{6}$/.test(color)) return reply(interaction, 'Invalid color', 'Use a hex color like #EB459E.', 'error');
        const perms = new PermissionsBitField();
        for (const permName of PRESETS[preset] || []) {
          if (permName !== 'Administrator' && PermissionFlagsBits[permName]) perms.add(PermissionFlagsBits[permName]);
        }
        const created = await guild.roles.create({
          name: name.slice(0, 100),
          color: color || null,
          hoist: interaction.options.getBoolean('hoist') ?? false,
          mentionable: interaction.options.getBoolean('mentionable') ?? false,
          permissions: perms,
          reason: `LUCA FX /role create by ${interaction.user.tag}`,
        });
        return reply(interaction, 'Role created', `Created <@&${created.id}> (${created.name}) with preset **${preset}**. Administrator permission is never granted automatically.`, 'success');
      }

      if (sub === 'delete') {
        if (!isAdminMember(interaction.member)) return reply(interaction, 'Admin only', 'Only administrators can delete roles.', 'error');
        const role = interaction.options.getRole('role', true);
        if (role.id === guild.id || role.managed) return reply(interaction, 'Role cannot be deleted', 'I cannot delete @everyone or a managed/integration role.', 'error');
        if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) return reply(interaction, 'Missing permission', 'I need the Manage Roles permission.', 'error');
        if (role.position >= guild.members.me.roles.highest.position) return reply(interaction, 'Role too high', 'That role is at or above my highest role, so I cannot delete it.', 'error');
        const name = role.name;
        await role.delete(`LUCA FX /role delete by ${interaction.user.tag}`);
        return reply(interaction, 'Role deleted', `Deleted role **${name}**.`, 'success');
      }
    } catch (error) {
      logger.error(`[LUCA /role] ${error.message}`);
      return reply(interaction, 'Role command failed', String(error.message).slice(0, 300), 'error');
    }
  },
};
