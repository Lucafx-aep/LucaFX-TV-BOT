// Builds a controlled knowledge block about the LUCA FX server for the AI assistant.

import { ChannelType } from 'discord.js';
import { LUCA_BRAND, FEATURE_DEFINITIONS } from '../../config/luca.js';
import { resolveFeatureChannel, isTextChannel } from './channels.js';

function truncate(text, max) {
  const str = String(text || '');
  return str.length > max ? `${str.slice(0, max - 3)}...` : str;
}

export function buildChannelDirectory(guild, lucaConfig) {
  const lines = [];
  const categories = [...guild.channels.cache.values()]
    .filter((c) => c.type === ChannelType.GuildCategory)
    .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));

  const mappedById = new Map(Object.entries(lucaConfig?.channels || {}).map(([key, id]) => [id, key]));

  const describe = (channel) => {
    const key = mappedById.get(channel.id);
    const kind = isTextChannel(channel) ? 'text' : 'voice';
    return `#${channel.name}${key ? ` [key:${key}]` : ''} (${kind})`;
  };

  for (const category of categories) {
    const children = [...category.children.cache.values()].sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
    if (children.length === 0) continue;
    lines.push(`${category.name}:`);
    for (const child of children) {
      lines.push(`  - ${describe(child)}`);
    }
  }

  const orphans = [...guild.channels.cache.values()]
    .filter((c) => !c.parentId && c.type !== ChannelType.GuildCategory && !c.isThread?.())
    .slice(0, 30);
  if (orphans.length > 0) {
    lines.push('Other channels:');
    for (const channel of orphans) lines.push(`  - ${describe(channel)}`);
  }

  return lines.join('\n');
}

export function buildKnowledgeText(guild, lucaConfig) {
  const knowledge = lucaConfig?.ai?.knowledge || {};
  const parts = [];

  parts.push(`Server name: ${guild.name}`);
  parts.push(`Community brand: ${LUCA_BRAND.name} (LUCA FX apps and website: ${LUCA_BRAND.website})`);
  parts.push(`Member count (approx): ${guild.memberCount}`);
  parts.push('');

  parts.push('CHANNEL DIRECTORY:');
  parts.push(truncate(buildChannelDirectory(guild, lucaConfig), 5000));
  parts.push('');

  const featureLines = Object.entries(lucaConfig?.features || {})
    .filter(([, feature]) => feature?.enabled)
    .map(([key, feature]) => {
      const channel = resolveFeatureChannel(guild, lucaConfig, key);
      const def = FEATURE_DEFINITIONS[key];
      return `- ${def?.label || key}: ${feature.frequency} at ${feature.time}${channel ? ` in #${channel.name}` : ''}`;
    });
  if (featureLines.length > 0) {
    parts.push('ACTIVE AUTOMATIONS:');
    parts.push(featureLines.join('\n'));
    parts.push('');
  }

  parts.push('SERVER RULES (admin-maintained):');
  parts.push(knowledge.rules ? truncate(knowledge.rules, 2500) : 'No custom rules text saved yet. Point members to the #server-rules and #rules-and-faq channels. Do not invent rules.');
  parts.push('');

  if (Array.isArray(knowledge.faq) && knowledge.faq.length > 0) {
    parts.push('FAQ:');
    for (const item of knowledge.faq.slice(0, 25)) {
      parts.push(`Q: ${truncate(item.question, 200)}\nA: ${truncate(item.answer, 400)}`);
    }
    parts.push('');
  }

  if (knowledge.lucafx) {
    parts.push('LUCA FX APPS / WEBSITE INFO:');
    parts.push(truncate(knowledge.lucafx, 2000));
    parts.push('');
  }

  if (Array.isArray(knowledge.tutorials) && knowledge.tutorials.length > 0) {
    parts.push('TUTORIALS:');
    for (const tutorial of knowledge.tutorials.slice(0, 15)) {
      parts.push(`- ${truncate(tutorial.title, 120)}: ${truncate(tutorial.content, 350)}`);
    }
    parts.push('');
  }

  if (Array.isArray(knowledge.bannedTopics) && knowledge.bannedTopics.length > 0) {
    parts.push(`Do not help with these topics: ${knowledge.bannedTopics.join(', ')}.`);
  }

  return parts.join('\n');
}

export function buildMemberSystemPrompt(guild, lucaConfig) {
  const base = lucaConfig?.ai?.systemPrompt || '';
  const knowledge = buildKnowledgeText(guild, lucaConfig);
  return [
    base,
    '',
    'SERVER KNOWLEDGE (authoritative for this server):',
    knowledge,
  ].join('\n');
}
