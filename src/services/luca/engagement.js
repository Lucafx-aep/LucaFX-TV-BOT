// Content generators for LUCA FX automated community engagement.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLeaderboard } from '../../utils/database.js';
import { FEATURE_DEFINITIONS, getFeatureLabel } from '../../config/luca.js';
import { resolveFeatureChannel } from './channels.js';
import { isGeminiConfigured, geminiGenerate, geminiJson, safeParseJson } from './gemini.js';
import {
  pickMovieRecommendation, pickTrailerDrop, buildMovieEmbed, buildTrailerEmbed, pickFromPool,
  DISCUSSION_PROMPTS, CONVERSATION_PROMPTS, INTRO_PROMPTS, CREATIVE_PROMPTS, GAMING_PROMPTS,
  TECH_TIPS, RULES_TIPS, POLL_TEMPLATES, isTmdbConfigured,
} from './media.js';
import { getUpcomingEvents, updateEvent, buildEventEmbed, formatEventTime } from './events.js';
import { getEvents } from './store.js';

export function hashString(input) {
  let hash = 2166136261;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function usedKeys(history, feature) {
  return (history || []).filter((entry) => entry.feature === feature).map((entry) => entry.dedupeKey);
}

async function aiText(config, prompt, { systemPrompt = 'You write short, friendly Discord community posts for LUCA FX, a movie, streaming and gaming community. Return plain text only, no markdown headings.', maxTokens = 180 } = {}) {
  if (!isGeminiConfigured() || !config?.ai?.enabled) return null;
  try {
    const { text } = await geminiGenerate({ lucaConfig: config, systemPrompt, prompt, temperature: 0.9, maxOutputTokens: maxTokens });
    return text.trim();
  } catch (error) {
    logger.debug(`[LUCA] AI text generation fallback: ${error.message}`);
    return null;
  }
}

function linkRow(label, url) {
  if (!url) return [];
  return [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(label.slice(0, 80)).setStyle(ButtonStyle.Link).setURL(url))];
}

function completionQuestion(title) {
  return DISCUSSION_PROMPTS[Math.floor(Math.random() * DISCUSSION_PROMPTS.length)];
}

async function generateMovieRecommendation(guild, config, history, slotKey) {
  const used = usedKeys(history, 'movie_recommendation');
  const excludeIds = used.filter((k) => k.startsWith('movie:')).map((k) => k.slice(6));
  const excludeTitles = used.filter((k) => k.startsWith('title:')).map((k) => k.slice(6));
  const movie = await pickMovieRecommendation(excludeIds, excludeTitles);
  if (!movie) return null;

  let discussion = `What did you think of **${movie.title}**? Would you recommend it?`;
  const aiQuestion = await aiText(
    config,
    `Write ONE short discussion question for a Discord movie channel about the film "${movie.title}" (${movie.year || 'unknown year'}). Do not spoil major plot points. Return only the question.`,
    { maxTokens: 80 },
  );
  if (aiQuestion && aiQuestion.length < 280) discussion = aiQuestion.replace(/^["']|["']$/g, '');

  const embed = buildMovieEmbed(movie, {
    discussion,
    footerNote: movie.source === 'tmdb' ? 'TMDb' : 'Curated list (no rating shown without TMDb)',
  });
  const components = linkRow('View on TMDb', movie.tmdbUrl);
  const dedupeKey = movie.id ? `movie:${movie.id}` : `title:${String(movie.title).toLowerCase()}`;
  return {
    payload: { embeds: [embed], components },
    dedupeKey,
    summary: `Movie recommendation: ${movie.title}${movie.year ? ` (${movie.year})` : ''}`,
  };
}

async function generateTrailerDrop(config, history) {
  const used = usedKeys(history, 'trailer_drop').filter((k) => k.startsWith('trailer:')).map((k) => k.slice(8));
  const movie = await pickTrailerDrop(used);
  if (!movie) return null;
  const embed = buildTrailerEmbed(movie);
  const components = linkRow('Watch Trailer', movie.trailerUrl);
  return {
    payload: { embeds: [embed], components },
    dedupeKey: `trailer:${movie.id}`,
    summary: `Trailer drop: ${movie.title}`,
  };
}

async function generateMovieDiscussion(config, history) {
  const recentKeys = new Set(usedKeys(history, 'movie_discussion').slice(-20));
  let question = null;
  if (isGeminiConfigured() && config.ai?.enabled) {
    try {
      const { data } = await geminiJson({
        lucaConfig: config,
        systemPrompt: 'You create safe, friendly Discord movie discussion prompts. Return JSON only: {"question": string}. No spoilers of major plot twists. Under 200 characters.',
        prompt: `Create a fresh movie or TV discussion question. Avoid these recent questions: ${[...recentKeys].slice(-8).map((k) => k.replace(/^q:/, '')).join(' | ') || 'none'}`,
        temperature: 0.95,
        maxOutputTokens: 120,
      });
      if (typeof data.question === 'string' && data.question.trim().length > 8) question = data.question.trim().slice(0, 280);
    } catch {
      question = null;
    }
  }
  if (!question) {
    const { item } = pickFromPool(DISCUSSION_PROMPTS, [...recentKeys], (q) => `q:${hashString(q)}`);
    question = item;
  }
  const dedupeKey = `q:${hashString(question)}`;
  const embed = createEmbed({
    title: 'Movie Discussion',
    description: question,
    color: 'fuchsia',
    fields: [{ name: 'How to join', value: 'Reply in this channel with your answer. Add spoiler tags for plot details.' }],
  });
  return { payload: { embeds: [embed] }, dedupeKey, summary: `Movie discussion: ${question}` };
}

async function generatePollOfTheWeek(config, history, slotKey) {
  const recent = new Set(usedKeys(history, 'poll_of_the_week').slice(-12));
  let pollData = null;
  if (isGeminiConfigured() && config.ai?.enabled) {
    try {
      const { data } = await geminiJson({
        lucaConfig: config,
        systemPrompt: 'You create weekly Discord polls for a movie, streaming, gaming and tech community called LUCA FX. Return JSON only: {"topic": string, "question": string, "options": string[]}. Use 3 to 5 short options (max 55 characters each) and a question under 300 characters.',
        prompt: `Create a fresh weekly poll. Rotate between movie, TV, gaming, technology and community topics. Avoid repeating these questions: ${[...recent].slice(-6).join(' | ') || 'none'}`,
        temperature: 0.95,
        maxOutputTokens: 250,
      });
      if (typeof data.question === 'string' && Array.isArray(data.options)) {
        const options = data.options.map((o) => String(o).trim().slice(0, 55)).filter(Boolean).slice(0, 10);
        if (options.length >= 2 && data.question.length <= 300) {
          pollData = { question: data.question.trim(), options };
        }
      }
    } catch {
      pollData = null;
    }
  }
  if (!pollData) {
    const { item } = pickFromPool(POLL_TEMPLATES, [...recent], (t) => `poll:${t.id}`);
    pollData = { question: item.question, options: item.options };
  }

  const dedupeKey = `poll:${slotKey}:${hashString(pollData.question)}`;
  const embed = createEmbed({
    title: 'Poll of the Week',
    description: `${pollData.question}\n\nVote below. Results appear when the poll ends.`,
    color: 'info',
  });
  return {
    payload: {
      embeds: [embed],
      poll: {
        question: { text: pollData.question.slice(0, 300) },
        answers: pollData.options.map((text) => ({ text })),
        duration: 48,
        allowMultiselect: false,
      },
    },
    dedupeKey,
    summary: `Poll of the week: ${pollData.question}`,
  };
}

async function generateCommunityHighlight(client, guild, config, history, slotKey) {
  const dedupeKey = `highlight:${slotKey}`;
  const optOut = new Set(config.highlightOptOut || []);
  let leaders = [];
  try {
    leaders = await getLeaderboard(client, guild.id, 5);
  } catch {
    leaders = [];
  }
  leaders = leaders.filter((entry) => entry?.userId && !optOut.has(entry.userId) && guild.members.cache.get(entry.userId) && !guild.members.cache.get(entry.userId).user.bot);

  const events = await getEvents(client, guild.id);
  const recentContests = events.filter((e) => e.type === 'contest' && Date.now() - new Date(e.startAt).getTime() < 14 * 86400000 && Array.isArray(e.participants) && e.participants.length > 0);

  if (leaders.length === 0 && recentContests.length === 0) return null;

  const fields = [];
  if (leaders.length > 0) {
    fields.push({
      name: 'Most Active Members (XP)',
      value: leaders.slice(0, 3).map((entry, index) => `${index + 1}. <@${entry.userId}> - level ${entry.level || 0} (${entry.totalXp || 0} XP)`).join('\n'),
    });
  }
  for (const contest of recentContests.slice(0, 2)) {
    fields.push({
      name: `Contest: ${contest.title}`.slice(0, 256),
      value: `${contest.participants.length} participant(s). Thank you for taking part!`,
    });
  }
  fields.push({ name: 'Privacy', value: 'Members can ask staff to opt out of highlights at any time.' });

  const blurb = await aiText(config, `Write a short warm community highlight message (2 sentences) for the LUCA FX server. Mention that active members and contest participants are featured this week. Do not invent names or facts.`, { maxTokens: 120 });

  const embed = createEmbed({
    title: 'Community Highlights',
    description: blurb || 'Here are some community members who made LUCA FX active this week. Thank you all!',
    color: 'warning',
    fields,
  });
  return { payload: { embeds: [embed] }, dedupeKey, summary: 'Community highlights' };
}

async function generateEventAnnouncement(client, guild, config, history, slotKey) {
  const upcoming = await getUpcomingEvents(client, guild.id);
  const notAnnounced = upcoming.filter((e) => !e.announced).slice(0, 5);
  if (notAnnounced.length === 0) return null;
  const timezone = config.timezone;
  const fields = notAnnounced.map((event) => ({
    name: `${event.title} (${event.type === 'watch_party' ? 'Watch Party' : event.type})`.slice(0, 256),
    value: `${formatEventTime(event.startAt, timezone)}\n${event.description ? event.description.slice(0, 200) : 'Use /event list to see details.'}`.slice(0, 1024),
  }));
  const embed = createEmbed({
    title: 'Upcoming Community Events',
    description: 'Mark your calendar. Register with the buttons on each event post or with /event.',
    color: 'fuchsia',
    fields,
  });
  for (const event of notAnnounced) {
    await updateEvent(client, guild.id, event.id, { announced: true }).catch(() => {});
  }
  return {
    payload: { embeds: [embed] },
    dedupeKey: `events:${slotKey}:${notAnnounced.map((e) => e.id).join(',')}`.slice(0, 100),
    summary: `Event announcement (${notAnnounced.length} events)`,
  };
}

async function generateStreamingSchedule(client, guild, config, history, slotKey) {
  const upcoming = await getUpcomingEvents(client, guild.id);
  const relevant = upcoming.filter((e) => ['stream', 'watch_party', 'event', 'tournament'].includes(e.type)).slice(0, 8);
  if (relevant.length === 0) return null;
  const timezone = config.timezone;
  const lines = relevant.map((event) => `- <t:${Math.floor(new Date(event.startAt).getTime() / 1000)}:F> (<t:${Math.floor(new Date(event.startAt).getTime() / 1000)}:R>) - **${event.title}** (${event.type === 'watch_party' ? 'Watch Party' : event.type})${event.channelId ? ` in <#${event.channelId}>` : ''}`);
  const embed = createEmbed({
    title: 'Streaming & Event Schedule',
    description: `${lines.join('\n')}\n\nTimes shown in your local timezone. Admins can add events with /event create.`,
    color: 'error',
    fields: [{ name: 'Timezone used by staff', value: timezone, inline: true }],
  });
  return { payload: { embeds: [embed] }, dedupeKey: `schedule:${slotKey}`, summary: 'Streaming schedule' };
}

function makePoolGenerator(featureKey, pool, keyPrefix, { aiPrompt = null, title, description = null, color = 'info', fields = [] }) {
  return async function generate(config, history) {
    const recent = new Set(usedKeys(history, featureKey).slice(-15));
    let text = null;
    if (aiPrompt) {
      text = await aiText(config, `${aiPrompt}\nAvoid repeating these recent posts: ${[...recent].slice(-6).join(' | ') || 'none'}\nReturn only the post text, under 240 characters.`, { maxTokens: 120 });
      if (text && (recent.has(`${keyPrefix}:${hashString(text)}`) || text.length < 6)) text = null;
    }
    if (!text) {
      const { item } = pickFromPool(pool, [...recent], (entry) => `${keyPrefix}:${hashString(entry)}`);
      text = item;
    }
    const embed = createEmbed({ title, description: description ? `${description}\n\n${text}` : text, color, fields });
    return { payload: { embeds: [embed] }, dedupeKey: `${keyPrefix}:${hashString(text)}`, summary: `${title}: ${String(text).slice(0, 60)}` };
  };
}

const generateConversationStarter = makePoolGenerator('conversation_starter', CONVERSATION_PROMPTS, 'starter', {
  aiPrompt: 'Write one friendly, light general-chat conversation starter question for a Discord community. No politics, no drama, no personal data requests.',
  title: 'Conversation Starter',
  description: 'Let us get the chat going.',
  color: 'info',
});

const generateIntroductionPrompt = makePoolGenerator('introduction_prompt', INTRO_PROMPTS, 'intro', {
  aiPrompt: 'Write one short friendly prompt inviting a new member to introduce themselves in a Discord introduction channel.',
  title: 'Introduce Yourself',
  description: 'New members and regulars are welcome to say hello.',
  color: 'success',
});

const generateCreativePrompt = makePoolGenerator('creative_prompt', CREATIVE_PROMPTS, 'creative', {
  aiPrompt: 'Write one short friendly prompt inviting members to share art, cosplay, music or writing in a Discord creative corner. Keep it safe for work.',
  title: 'Creative Corner Prompt',
  description: 'Show us what you are working on.',
  color: 'fuchsia',
});

const generateGamingPrompt = makePoolGenerator('gaming_prompt', GAMING_PROMPTS, 'gaming', {
  aiPrompt: 'Write one short friendly gaming discussion or looking-for-group prompt for a Discord game zone. Keep it safe for work.',
  title: 'Game Zone Prompt',
  description: 'Talk games, share clips or find a squad.',
  color: 'blurple',
});

const generateTechTip = makePoolGenerator('tech_tip', TECH_TIPS, 'tech', {
  aiPrompt: 'Write one short, accurate, practical technology tip or question for a Discord tech-talk channel. It must be safe and general. Do not mention specific prices or claims that may be outdated.',
  title: 'Tech Talk Tip',
  color: 'success',
});

const generateRulesReminder = makePoolGenerator('rules_reminder', RULES_TIPS, 'rules', {
  title: 'Rules Reminder',
  color: 'warning',
});

async function generateTutorialShare(guild, config, history) {
  const tutorials = Array.isArray(config.ai?.knowledge?.tutorials) ? config.ai.knowledge.tutorials : [];
  if (tutorials.length === 0) return null;
  const recent = new Set(usedKeys(history, 'tutorial_share').slice(-15));
  const { item } = pickFromPool(tutorials, [...recent], (t) => `tutorial:${hashString(t.title)}`);
  const dedupeKey = `tutorial:${hashString(item.title)}`;
  const embed = createEmbed({
    title: `Tutorial Hub: ${String(item.title).slice(0, 180)}`,
    description: `${item.content}\n\n${item.url ? `[Open tutorial](${item.url})` : ''}`.trim(),
    color: 'primary',
    fields: [{ name: 'How to add tutorials', value: 'Staff can add tutorials with /config knowledge type:tutorial.' }],
  });
  return { payload: { embeds: [embed] }, dedupeKey, summary: `Tutorial: ${item.title}` };
}

/**
 * Build the content for a scheduled feature slot.
 * Returns { payload, dedupeKey, summary } or null when there is nothing worth posting.
 */
export async function generateFeatureContent({ client, guild, config, featureKey, slotKey, history, feature }) {
  try {
    switch (featureKey) {
      case 'movie_recommendation':
        return await generateMovieRecommendation(guild, config, history, slotKey);
      case 'trailer_drop':
        return await generateTrailerDrop(config, history);
      case 'movie_discussion':
        return await generateMovieDiscussion(config, history);
      case 'poll_of_the_week':
        return await generatePollOfTheWeek(config, history, slotKey);
      case 'community_highlight':
        return await generateCommunityHighlight(client, guild, config, history, slotKey);
      case 'event_announcement':
        return await generateEventAnnouncement(client, guild, config, history, slotKey);
      case 'streaming_schedule':
        return await generateStreamingSchedule(client, guild, config, history, slotKey);
      case 'conversation_starter':
        return await generateConversationStarter(config, history);
      case 'introduction_prompt':
        return await generateIntroductionPrompt(config, history);
      case 'creative_prompt':
        return await generateCreativePrompt(config, history);
      case 'gaming_prompt':
        return await generateGamingPrompt(config, history);
      case 'tech_tip':
        return await generateTechTip(config, history);
      case 'tutorial_share':
        return await generateTutorialShare(guild, config, history);
      case 'rules_reminder':
        return await generateRulesReminder(config, history);
      default:
        return null;
    }
  } catch (error) {
    logger.error(`[LUCA] Content generation failed for ${featureKey}: ${error.message}`);
    return null;
  }
}

export function serializePayload(payload) {
  const out = {};
  if (Array.isArray(payload.embeds)) out.embeds = payload.embeds.map((embed) => (typeof embed?.toJSON === 'function' ? embed.toJSON() : embed));
  if (Array.isArray(payload.components)) out.components = payload.components.map((row) => (typeof row?.toJSON === 'function' ? row.toJSON() : row));
  if (payload.poll) out.poll = payload.poll;
  if (payload.content) out.content = payload.content;
  return out;
}

export function featureScheduleText(feature) {
  const def = FEATURE_DEFINITIONS[feature?.channelKey] || {};
  const freq = feature.frequency === 'weekly'
    ? `weekly on ${(feature.daysOfWeek || []).map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d] || d).join(', ')}`
    : feature.frequency === 'interval'
      ? `every ${feature.intervalDays || 1} day(s)`
      : 'daily';
  return `${freq} at ${feature.time}${feature.timezone ? ` (${feature.timezone})` : ''}`;
}

export { resolveFeatureChannel, getFeatureLabel, isTmdbConfigured, formatEventTime };
