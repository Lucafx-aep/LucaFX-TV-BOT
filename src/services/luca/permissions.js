// Permission helpers for LUCA FX commands and automations.
// Discord permissions are always checked live on the member object.

import { PermissionFlagsBits } from 'discord.js';
import { botConfig, isBotOwner } from '../../config/bot.js';

export function isOwner(userId) {
  return isBotOwner(userId);
}

export function isAdminMember(member) {
  if (!member) return false;
  if (isOwner(member.id)) return true;
  if (member.guild?.ownerId === member.id) return true;
  return Boolean(member.permissions?.has?.(PermissionFlagsBits.Administrator) || member.permissions?.has?.(PermissionFlagsBits.ManageGuild));
}

export function isModeratorMember(member, guildConfig = null, lucaConfig = null) {
  if (!member) return false;
  if (isAdminMember(member)) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.ModerateMembers)) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.KickMembers)) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.BanMembers)) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.ManageMessages)) return true;

  const roleIds = [
    guildConfig?.modRole,
    lucaConfig?.roles?.moderator,
    lucaConfig?.roles?.staff,
  ].filter(Boolean);
  return roleIds.some((roleId) => member.roles?.cache?.has?.(roleId));
}

export function isStaffMember(member, guildConfig = null, lucaConfig = null) {
  if (!member) return false;
  if (isModeratorMember(member, guildConfig, lucaConfig)) return true;
  const staffRoleIds = [
    guildConfig?.staffRole,
    lucaConfig?.roles?.staff,
  ].filter(Boolean);
  return staffRoleIds.some((roleId) => member.roles?.cache?.has?.(roleId));
}

export function isVipMember(member, lucaConfig = null) {
  if (!member) return false;
  if (isStaffMember(member, null, lucaConfig)) return true;
  const roleIds = [lucaConfig?.roles?.vip, lucaConfig?.roles?.premium].filter(Boolean);
  return roleIds.some((roleId) => member.roles?.cache?.has?.(roleId));
}

export function botCan(member, permission) {
  return Boolean(member?.permissions?.has?.(permission));
}

export function canBotActOn(me, targetMember) {
  if (!me || !targetMember) return false;
  if (targetMember.id === targetMember.guild?.ownerId) return false;
  if (me.id === targetMember.id) return false;
  return me.roles.highest.position > targetMember.roles.highest.position;
}

export function requireAdmin(member) {
  return isAdminMember(member);
}

export const ADMIN_PERMISSION_GUIDE = `Administrator, Manage Server, or the bot owner (OWNER_IDS).`;
