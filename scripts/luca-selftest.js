// LUCA FX self-test: offline checks for the pure logic and the scheduler pipeline.
// Uses in-memory storage and fake Discord objects. No Discord login, no network.
// Run: npm run test:luca

import assert from 'node:assert/strict';
import { Collection, ChannelType, PermissionFlagsBits } from 'discord.js';

import { db } from '../src/utils/database/wrapper.js';
import { MemoryStorage } from '../src/utils/memoryStorage.js';
import { DEFAULT_ESCALATION, SERVER_TEMPLATE, TEMPLATE_CHANNELS, LUCA_BRAND } from '../src/config/luca.js';

import {
  normalizeName, computeServerMapping, resolveFeatureChannel, buildServerSnapshot,
} from '../src/services/luca/channels.js';
import {
  analyzeContent, analyzeFlood, computeEscalation, extractUrls, extractInviteCodes,
  handleAutomod, resetAutomodMemory, handleMemberJoin, computeEscalation as _ce,
} from '../src/services/luca/automod.js';
import {
  getLocalParts, computeDueSlot, isWithinQuietHours, parseHHMM, processGuildScheduler, resolvePendingPost,
} from '../src/services/luca/scheduler.js';
import {
  getLucaConfig, updateLucaConfig, saveLucaConfig, getHistory, getPending, getViolations, getEvents, getJobState,
} from '../src/services/luca/store.js';
import { validateAdminAction, ruleBasedAdminIntent, computeJoinStats, answerMemberQuestion, splitMessage } from '../src/services/luca/ai.js';
import { generateFeatureContent } from '../src/services/luca/engagement.js';
import { buildDefaultLucaConfig } from '../src/config/luca.js';

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  FAIL  ${name}: ${error.message}`);
  }
}

// ---------- Test doubles ----------
db.db = new MemoryStorage();
db.initialized = true;
db.useFallback = true;
db.connectionType = 'memory';

function makeFakeChannel({ id, name, type = ChannelType.GuildText, parentId = null, guild }) {
  const messages = [];
  const channel = {
    id, name, type, parentId, guild, messages,
    isTextBased: () => type !== ChannelType.GuildVoice,
    permissionsFor: () => ({ has: () => true }),
    toString: () => `<#${id}>`,
    send: async (payload) => {
      messages.push(payload);
      return { id: `msg_${id}_${messages.length}`, channelId: id };
    },
    delete: async () => {},
  };
  return channel;
}

let nextId = 100000000000001n;
function makeFakeGuild({ withTemplateChannels = true, extraChannels = [] } = {}) {
  const guild = {
    id: '111111111111111111',
    name: 'LUCA FX',
    memberCount: 10,
    ownerId: '222222222222222222',
    channels: { cache: new Collection() },
    roles: { cache: new Collection() },
    members: { cache: new Collection() },
    client: null,
  };
  const me = {
    id: '999999999999999999',
    guild,
    permissions: { has: () => true },
    roles: { highest: { position: 100 } },
  };
  guild.members.me = me;
  guild.members.cache.set(me.id, me);
  guild.roles.cache.set(guild.id, { id: guild.id, name: '@everyone', position: 0, members: { size: 10 } });
  guild.roles.cache.set('role_moderator', { id: 'role_moderator', name: 'Moderator', position: 5, color: 0, members: { size: 1 }, managed: false });

  if (withTemplateChannels) {
    for (const category of SERVER_TEMPLATE) {
      const categoryId = `cat_${category.key}`;
      const cat = makeFakeChannel({ id: categoryId, name: `${category.emoji} ${category.name}`, type: ChannelType.GuildCategory, guild });
      guild.channels.cache.set(categoryId, cat);
      for (const entry of category.channels) {
        const id = `ch_${entry.key}`;
        const type = entry.type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText;
        const ch = makeFakeChannel({ id, name: entry.name, type, parentId: categoryId, guild });
        guild.channels.cache.set(id, ch);
      }
    }
  }
  for (const extra of extraChannels) {
    const id = `extra_${nextId++}`;
    const ch = makeFakeChannel({ id, name: extra.name, type: extra.type ?? ChannelType.GuildText, parentId: extra.parentId ?? null, guild });
    guild.channels.cache.set(id, ch);
  }
  nextId += 1n;
  return guild;
}

function makeFakeClient(guild) {
  const client = {
    user: { id: '999999999999999999', tag: 'LUCA FX#0001', bot: true },
    guilds: { cache: new Collection([[guild.id, guild]]) },
    isReady: () => true,
    db,
    commands: new Collection(),
  };
  guild.client = client;
  return client;
}

function makeFakeMember(guild, { id = '333333333333333333', permissions = [], isMod = false } = {}) {
  const perms = new Set(permissions.map((p) => PermissionFlagsBits[p] ?? p));
  if (isMod) {
    perms.add(PermissionFlagsBits.ModerateMembers);
    perms.add(PermissionFlagsBits.ManageMessages);
  }
  const member = {
    id,
    guild,
    client: guild.client,
    user: { id, tag: `User#${id.slice(-4)}`, bot: false, createdTimestamp: Date.now() - 365 * 86400000, username: `user${id.slice(-4)}` },
    displayName: `Member ${id.slice(-4)}`,
    roles: { cache: new Collection(), highest: { position: isMod || perms.has(PermissionFlagsBits.Administrator) ? 50 : 1, name: 'Role' } },
    permissions: { has: (flag) => perms.has(flag) },
    joinedTimestamp: Date.now(),
    timeout: async () => {},
    kick: async () => {},
    roles_add_calls: [],
  };
  member.roles.add = async (role) => { member.roles_add_calls.push(role); };
  guild.members.cache.set(id, member);
  return member;
}

function makeFakeMessage(guild, member, content, { channelId = 'ch_general-chat', mentionsUsers = 0, mentionsRoles = 0 } = {}) {
  const channel = guild.channels.cache.get(channelId) || makeFakeChannel({ id: channelId, name: 'test', guild });
  const deleted = { value: false };
  const replyPayloads = [];
  const message = {
    id: `m_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    guild,
    member,
    author: member.user,
    content,
    channel,
    mentions: { users: new Collection(Array.from({ length: mentionsUsers }, (_, i) => [`u${i}`, { id: `u${i}` }])), roles: new Collection(Array.from({ length: mentionsRoles }, (_, i) => [`r${i}`, { id: `r${i}` }])) },
    client: guild.client,
    delete: async () => { deleted.value = true; },
    reply: async (payload) => { replyPayloads.push(payload); return { id: 'reply1' }; },
    deleted,
    replyPayloads,
  };
  return message;
}

// ---------- Tests ----------
console.log('LUCA FX self-test (offline, memory storage, fake Discord)');

await test('config defaults use Africa/Addis_Ababa timezone and LUCA brand', () => {
  const config = buildDefaultLucaConfig();
  assert.equal(config.timezone, LUCA_BRAND.defaultTimezone);
  assert.equal(config.timezone, 'Africa/Addis_Ababa');
  assert.ok(config.features.movie_recommendation.enabled);
  assert.equal(config.features.movie_recommendation.channelKey, 'movie-recommendations');
  assert.equal(config.moderation.escalation.find((s) => s.action === 'ban').requireConfirmation, true);
});

await test('server template matches all screenshot channels and categories by live names', () => {
  const guild = makeFakeGuild();
  const mapping = computeServerMapping(guild);
  assert.equal(Object.keys(mapping.categories).length, SERVER_TEMPLATE.length);
  assert.equal(Object.keys(mapping.channels).length, TEMPLATE_CHANNELS.length);
  assert.equal(mapping.missing.length, 0);
  assert.equal(mapping.ambiguous.length, 0);
  assert.equal(mapping.channels['movie-recommendations'], 'ch_movie-recommendations');
  assert.equal(mapping.channels['vip-announcements'], 'ch_vip-announcements');
  assert.equal(mapping.channels['go-live-notifications'], 'ch_go-live-notifications');
});

await test('channel mapping is name based and detects renamed channels', () => {
  assert.equal(normalizeName('⭐｜ movie-recommendations'), 'movierecommendations');
  assert.equal(normalizeName('📢 announcements'), 'announcements');
  const guild = makeFakeGuild({ withTemplateChannels: false, extraChannels: [{ name: '💬｜general-chat' }, { name: '🎬｜movie-recommendations' }] });
  const mapping = computeServerMapping(guild);
  assert.ok(mapping.channels['general-chat']);
  assert.ok(mapping.channels['movie-recommendations']);
  assert.ok(mapping.missing.length > 50);
});

await test('feature channel resolves from saved config, then from live names', async () => {
  const guild = makeFakeGuild();
  const config = buildDefaultLucaConfig();
  const ch = resolveFeatureChannel(guild, config, 'movie_recommendation');
  assert.equal(ch.id, 'ch_movie-recommendations');
  const configured = { ...config, features: { ...config.features, movie_recommendation: { ...config.features.movie_recommendation, channelId: 'ch_movie-discussion' } } };
  assert.equal(resolveFeatureChannel(guild, configured, 'movie_recommendation').id, 'ch_movie-discussion');
});

await test('saved config persists and deep-merges without losing feature defaults', async () => {
  const client = makeFakeClient(makeFakeGuild());
  const guildId = '222222222222222222';
  const initial = await getLucaConfig(client, guildId);
  assert.equal(initial.timezone, 'Africa/Addis_Ababa');
  await updateLucaConfig(client, guildId, { timezone: 'Europe/Berlin', features: { movie_recommendation: { time: '19:30', enabled: false } } });
  const updated = await getLucaConfig(client, guildId);
  assert.equal(updated.timezone, 'Europe/Berlin');
  assert.equal(updated.features.movie_recommendation.time, '19:30');
  assert.equal(updated.features.movie_recommendation.enabled, false);
  assert.equal(updated.features.movie_recommendation.channelKey, 'movie-recommendations');
  assert.equal(updated.moderation.escalation.length, DEFAULT_ESCALATION.length);
});

await test('AutoMod content analysis: clean message has no findings', () => {
  const rules = buildDefaultLucaConfig().moderation.rules;
  assert.deepEqual(analyzeContent('Hello everyone, movie night at 8?', rules), []);
  assert.deepEqual(extractInviteCodes('join discord.gg/abc123 now'), ['abc123']);
  assert.equal(extractUrls('see https://www.youtube.com/watch?v=abc and www.example.org')[0].host, 'youtube.com');
});

await test('AutoMod blocks invite links except allowlisted codes', () => {
  const rules = buildDefaultLucaConfig().moderation.rules;
  rules.invites.allowCodes = ['lucafx'];
  assert.equal(analyzeContent('join discord.gg/evilcode', rules).some((f) => f.type === 'invite'), true);
  assert.equal(analyzeContent('join discord.gg/lucafx', rules).some((f) => f.type === 'invite'), false);
});

await test('AutoMod blocks shorteners and suspicious links but allows allowlisted domains', () => {
  const rules = buildDefaultLucaConfig().moderation.rules;
  assert.equal(analyzeContent('watch https://bit.ly/abc', rules).some((f) => f.type === 'link'), true);
  assert.equal(analyzeContent('free nitro at https://discord-nitro-gift.com/claim', rules).some((f) => f.type === 'suspicious_link'), true);
  assert.equal(analyzeContent('trailer https://www.youtube.com/watch?v=abc', rules).length, 0);
  assert.equal(analyzeContent('http://192.168.1.10/login', rules).some((f) => f.type === 'suspicious_link'), true);
});

await test('AutoMod mention spam, caps and profanity', () => {
  const rules = buildDefaultLucaConfig().moderation.rules;
  assert.equal(analyzeContent('hi', rules, { userMentions: 6 }).some((f) => f.type === 'mention_spam'), true);
  assert.equal(analyzeContent('@everyone free stuff', rules).some((f) => f.type === 'mention_spam'), true);
  assert.equal(analyzeContent('THIS IS A VERY LOUD MESSAGE IN CAPS', rules).some((f) => f.type === 'caps'), true);
  assert.equal(analyzeContent('what the fuck is this', rules).some((f) => f.type === 'profanity'), true);
  assert.equal(analyzeContent('class assignment', rules).some((f) => f.type === 'profanity'), false);
});

await test('AutoMod flood and duplicate detection', () => {
  resetAutomodMemory();
  const rules = buildDefaultLucaConfig().moderation.rules;
  const now = Date.now();
  const results = [];
  for (let i = 0; i < 6; i += 1) results.push(analyzeFlood('g1', 'u1', `message ${i}`, rules, now + i * 100));
  assert.equal(results.at(-1).some((f) => f.type === 'spam'), true);
  resetAutomodMemory();
  let dup = [];
  for (let i = 0; i < 4; i += 1) dup = analyzeFlood('g1', 'u2', 'same text here', rules, now + i * 100);
  assert.equal(dup.some((f) => f.type === 'duplicate'), true);
});

await test('escalation ladder maps strikes to actions and expires old strikes', () => {
  const now = Date.now();
  const mk = (n, age = 0) => Array.from({ length: n }, () => ({ at: now - age, types: ['spam'] }));
  assert.equal(computeEscalation(mk(1), DEFAULT_ESCALATION, 168, now).step.action, 'warn');
  assert.equal(computeEscalation(mk(2), DEFAULT_ESCALATION, 168, now).step, null);
  assert.equal(computeEscalation(mk(3), DEFAULT_ESCALATION, 168, now).step.action, 'timeout');
  assert.equal(computeEscalation(mk(5), DEFAULT_ESCALATION, 168, now).step.action, 'kick');
  const banStep = computeEscalation(mk(7), DEFAULT_ESCALATION, 168, now).step;
  assert.equal(banStep.action, 'ban');
  assert.equal(banStep.requireConfirmation, true);
  assert.equal(computeEscalation(mk(7, 200 * 3600 * 1000), DEFAULT_ESCALATION, 168, now).strikes, 0);
});

await test('timezone helpers: Addis Ababa is UTC+3 and quiet hours wrap midnight', () => {
  const local = getLocalParts(new Date('2026-01-01T15:30:00Z'), 'Africa/Addis_Ababa');
  assert.equal(local.dateKey, '2026-01-01');
  assert.equal(local.hour, 18);
  assert.equal(local.minute, 30);
  assert.equal(local.minutesOfDay, 18 * 60 + 30);
  assert.equal(parseHHMM('23:30').minutes, 1410);
  assert.equal(parseHHMM('25:00'), null);
  assert.equal(isWithinQuietHours({ start: '23:00', end: '07:00' }, 23 * 60 + 30), true);
  assert.equal(isWithinQuietHours({ start: '23:00', end: '07:00' }, 6 * 60 + 59), true);
  assert.equal(isWithinQuietHours({ start: '23:00', end: '07:00' }, 7 * 60), false);
  assert.equal(isWithinQuietHours({ start: '23:00', end: '07:00' }, 12 * 60), false);
  assert.equal(isWithinQuietHours({ start: null, end: null }, 600), false);
});

await test('scheduler due-slot logic: due, already done, missed, weekly filter', () => {
  const now = new Date('2026-01-01T15:30:00Z').getTime(); // 18:30 Addis
  const feature = { enabled: true, frequency: 'daily', time: '18:00', daysOfWeek: [], intervalDays: 1 };
  const due = computeDueSlot(feature, now, 'Africa/Addis_Ababa', {}, 180);
  assert.equal(due.due, true);
  assert.equal(due.slotKey, '2026-01-01');
  assert.equal(computeDueSlot(feature, now, 'Africa/Addis_Ababa', { slot: '2026-01-01', status: 'posted' }, 180), null);
  const missed = computeDueSlot({ ...feature, time: '10:00' }, now, 'Africa/Addis_Ababa', {}, 180);
  assert.equal(missed.missed, true);
  assert.equal(computeDueSlot({ ...feature, time: '19:00' }, now, 'Africa/Addis_Ababa', {}, 180), null);
  // 2026-01-01 is a Thursday (weekday 4)
  assert.equal(computeDueSlot({ ...feature, frequency: 'weekly', daysOfWeek: [4] }, now, 'Africa/Addis_Ababa', {}, 180)?.due, true);
  assert.equal(computeDueSlot({ ...feature, frequency: 'weekly', daysOfWeek: [1] }, now, 'Africa/Addis_Ababa', {}, 180), null);
  assert.equal(computeDueSlot({ ...feature, enabled: false }, now, 'Africa/Addis_Ababa', {}, 180), null);
  const interval = computeDueSlot({ ...feature, frequency: 'interval', intervalDays: 2 }, now, 'Africa/Addis_Ababa', {}, 180);
  assert.ok(interval === null || interval.due === true || interval.missed === true);
});

await test('AI admin action validation and whitelist', () => {
  const create = validateAdminAction({ action: 'create_role', params: { name: 'VIP', permissions: ['Administrator'], color: '#EB459E' } });
  assert.equal(create.action, 'create_role');
  assert.equal(create.params.name, 'VIP');
  assert.equal(create.params.permissions, undefined);
  assert.equal(create.params.color, '#EB459E');
  assert.equal(validateAdminAction({ action: 'run_shell', params: { cmd: 'rm -rf /' } }).action, 'unknown');
  assert.equal(validateAdminAction({ action: 'create_role', params: { name: '@everyone' } }).action, 'unknown');
  assert.equal(validateAdminAction({ action: 'set_feature_enabled', params: { feature: 'movie_recommendation', enabled: false } }).params.enabled, false);
  assert.ok(validateAdminAction({ action: 'set_feature_enabled', params: { feature: 'nope', enabled: true } }).invalid);
  assert.equal(validateAdminAction({ action: 'set_feature_time', params: { feature: 'movie_recommendation', time: '18:30' } }).params.time, '18:30');
  assert.ok(validateAdminAction({ action: 'set_feature_time', params: { feature: 'movie_recommendation', time: '99:99' } }).invalid);
  assert.ok(validateAdminAction({ action: 'create_poll', params: { question: 'Pick one', options: ['A'] } }).invalid);
  assert.equal(validateAdminAction({ action: 'create_poll', params: { question: 'Pick one', options: ['A', 'B'] } }).action, 'create_poll');
  assert.ok(validateAdminAction({ action: 'schedule_event', params: { title: 'Party', startAt: '2001-01-01T00:00:00Z' } }).invalid);
  assert.equal(validateAdminAction({ action: 'get_joins', params: { days: 7 } }).params.days, 7);
});

await test('rule-based admin interpreter handles the documented example requests', () => {
  const r1 = ruleBasedAdminIntent('Create a new VIP role.');
  assert.equal(r1.action, 'create_role');
  assert.match(r1.params.name, /VIP/i);
  const r2 = ruleBasedAdminIntent('Disable automatic movie recommendations');
  assert.equal(r2.action, 'set_feature_enabled');
  assert.equal(r2.params.feature, 'movie_recommendation');
  assert.equal(r2.params.enabled, false);
  const r3 = ruleBasedAdminIntent('Change the movie recommendation channel to #movie-recommendations');
  assert.equal(r3.action, 'set_feature_channel');
  assert.equal(r3.params.feature, 'movie_recommendation');
  assert.equal(r3.params.channel, 'movie-recommendations');
  const r4 = ruleBasedAdminIntent('How many people joined this week?');
  assert.equal(r4.action, 'get_joins');
  assert.equal(r4.params.days, 7);
  const r5 = ruleBasedAdminIntent('Explain why <@123456789012345678> received a warning');
  assert.equal(r5.action, 'explain_warning');
  assert.equal(r5.params.user, '123456789012345678');
  const r6 = ruleBasedAdminIntent('Post an announcement about the new LUCA FX update');
  assert.equal(r6.action, 'post_announcement');
  assert.match(r6.params.message, /LUCA FX update/i);
  const r7 = ruleBasedAdminIntent('Set up a daily movie recommendation');
  assert.equal(['set_feature_enabled', 'set_feature_frequency', 'unknown'].includes(r7.action), true);
});

await test('Gemini fallback: member AI returns a friendly message when no API key is set', async () => {
  const previous = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const guild = makeFakeGuild();
    const client = makeFakeClient(guild);
    const member = makeFakeMember(guild);
    const config = buildDefaultLucaConfig();
    const result = await answerMemberQuestion({ client, guild, member, question: 'Hi', config });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'NOT_CONFIGURED');
    assert.match(result.text, /not configured/i);
    assert.equal(splitMessage('a'.repeat(2500)).length, 2);
  } finally {
    if (previous !== undefined) process.env.GEMINI_API_KEY = previous;
  }
});

await test('generateFeatureContent builds movie, poll and starter posts without AI or TMDb', async () => {
  const guild = makeFakeGuild();
  const client = makeFakeClient(guild);
  const config = buildDefaultLucaConfig();
  const history = [];
  const movie = await generateFeatureContent({ client, guild, config, featureKey: 'movie_recommendation', slotKey: 's', history });
  assert.ok(movie?.payload?.embeds?.length === 1);
  assert.equal(movie.dedupeKey.startsWith('movie:') || movie.dedupeKey.startsWith('title:'), true);
  const movieJson = movie.payload.embeds[0].toJSON();
  assert.match(movieJson.title, /Daily Movie Recommendation/);
  assert.ok(movieJson.fields.some((f) => f.name === 'Discussion Question'));
  assert.ok(!movieJson.fields.some((f) => f.name === 'TMDb Rating'), 'no rating is invented without TMDb');

  const poll = await generateFeatureContent({ client, guild, config, featureKey: 'poll_of_the_week', slotKey: '2026-W01', history });
  assert.ok(Array.isArray(poll.payload.poll.answers) && poll.payload.poll.answers.length >= 2);
  const starter = await generateFeatureContent({ client, guild, config, featureKey: 'conversation_starter', slotKey: 's', history });
  assert.ok(starter.payload.embeds.length === 1);
  const trailer = await generateFeatureContent({ client, guild, config, featureKey: 'trailer_drop', slotKey: 's', history });
  assert.equal(trailer, null, 'trailer_drop skips when TMDb is not configured');
  const events = await generateFeatureContent({ client, guild, config, featureKey: 'event_announcement', slotKey: 's', history });
  assert.equal(events, null, 'event announcement skips when no events exist');
});

await test('AutoMod end-to-end: dry run flags without deleting; real mode deletes and warns at strike 1', async () => {
  resetAutomodMemory();
  const guild = makeFakeGuild();
  const client = makeFakeClient(guild);
  const member = makeFakeMember(guild, { id: '444444444444444444' });
  const guildId = guild.id;
  await saveLucaConfig(client, guildId, buildDefaultLucaConfig());

  // dry run
  await updateLucaConfig(client, guildId, { moderation: { dryRun: true } });
  const dryMsg = makeFakeMessage(guild, member, 'join discord.gg/evilcode now');
  const handledDry = await handleAutomod(dryMsg, client);
  assert.equal(handledDry, true);
  assert.equal(dryMsg.deleted.value, false, 'dry run must not delete');
  const dryViolations = await getViolations(client, guildId, member.id);
  assert.equal(dryViolations.at(-1).action, 'dryrun:warn');

  // real mode: reset violations, first strike -> warning added, message deleted
  await saveLucaConfig(client, guildId, buildDefaultLucaConfig());
  const realMsg = makeFakeMessage(guild, member, 'join discord.gg/evilcode now');
  const handled = await handleAutomod(realMsg, client);
  assert.equal(handled, true);
  assert.equal(realMsg.deleted.value, true, 'real mode should delete the invite spam');
  const violations = await getViolations(client, guildId, member.id);
  assert.equal(violations.at(-1).action, 'warn');

  // exempt role has no action
  const mod = makeFakeMember(guild, { id: '555555555555555555', isMod: true });
  const modMsg = makeFakeMessage(guild, mod, 'join discord.gg/evilcode now');
  assert.equal(await handleAutomod(modMsg, client), false);
  assert.equal(modMsg.deleted.value, false);
  resetAutomodMemory();
});

await test('scheduler posts movie recommendation once, persists state, and prevents duplicates', async () => {
  resetAutomodMemory();
  const guild = makeFakeGuild();
  const client = makeFakeClient(guild);
  const guildId = guild.id;
  const base = buildDefaultLucaConfig();
  for (const key of Object.keys(base.features)) base.features[key].enabled = false;
  const now = Date.now();
  const local = getLocalParts(new Date(now), 'Africa/Addis_Ababa');
  const time = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
  base.features.movie_recommendation = {
    ...base.features.movie_recommendation, enabled: true, time, frequency: 'daily',
    daysOfWeek: [], quietHours: { start: null, end: null }, catchUpMinutes: 180, intervalDays: 1,
  };
  base.moderation.dryRun = false;
  base.channels = computeServerMapping(guild).channels;
  await saveLucaConfig(client, guildId, base);

  const summary1 = await processGuildScheduler(client, guild, now + 5 * 60000);
  assert.equal(summary1.posted, 1, `expected 1 post, got ${JSON.stringify(summary1)}`);
  const channel = guild.channels.cache.get('ch_movie-recommendations');
  assert.equal(channel.messages.length, 1);
  assert.ok(channel.messages[0].embeds?.length >= 1);

  const summary2 = await processGuildScheduler(client, guild, now + 6 * 60000);
  assert.equal(summary2.posted, 0, 'second tick must not post again');

  const jobState = await getJobState(client, guildId);
  assert.equal(jobState.movie_recommendation.status, 'posted');
  const history = await getHistory(client, guildId);
  assert.equal(history.filter((h) => h.feature === 'movie_recommendation' && h.posted).length, 1);
});

await test('scheduler respects dry run and approval mode', async () => {
  resetAutomodMemory();
  const guild = makeFakeGuild({ extraChannels: [{ name: 'staff-logs' }] });
  const client = makeFakeClient(guild);
  const guildId = guild.id;
  const base = buildDefaultLucaConfig();
  for (const key of Object.keys(base.features)) base.features[key].enabled = false;
  const now = Date.now();
  const local = getLocalParts(new Date(now), 'Africa/Addis_Ababa');
  const time = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
  base.channels = computeServerMapping(guild).channels;
  base.features.conversation_starter = { ...base.features.conversation_starter, enabled: true, time, frequency: 'daily', daysOfWeek: [], quietHours: { start: null, end: null }, catchUpMinutes: 180, intervalDays: 1 };
  base.moderation.dryRun = true;
  await saveLucaConfig(client, guildId, base);
  const dry = await processGuildScheduler(client, guild, now + 5 * 60000);
  assert.equal(dry.posted, 0);
  assert.equal(dry.skipped, 1);
  assert.equal(guild.channels.cache.get('ch_general-chat').messages.length, 0);

  // approval mode
  const base2 = buildDefaultLucaConfig();
  for (const key of Object.keys(base2.features)) base2.features[key].enabled = false;
  const modLogChannel = [...guild.channels.cache.values()].find((c) => c.name === 'staff-logs');
  base2.channels = computeServerMapping(guild).channels;
  base2.moderation.logChannelId = modLogChannel.id;
  base2.features.conversation_starter = { ...base2.features.conversation_starter, enabled: true, time, frequency: 'daily', daysOfWeek: [], quietHours: { start: null, end: null }, catchUpMinutes: 180, intervalDays: 1, requireApproval: true };
  await saveLucaConfig(client, guildId, base2);
  const pendingSummary = await processGuildScheduler(client, guild, now + 5 * 60000);
  assert.equal(pendingSummary.pending, 1);
  assert.equal(guild.channels.cache.get('ch_general-chat').messages.length, 0);
  const pending = await getPending(client, guildId);
  const item = pending.find((p) => p.type === 'feature_post' && p.status === 'pending');
  assert.ok(item);
  const mod = makeFakeMember(guild, { id: '666666666666666666', isMod: true });
  const resolved = await resolvePendingPost(client, guildId, item.id, true, mod);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(guild.channels.cache.get('ch_general-chat').messages.length, 1);
});

await test('pending AutoMod ban needs moderator confirmation and never runs automatically', async () => {
  resetAutomodMemory();
  const guild = makeFakeGuild();
  const client = makeFakeClient(guild);
  const member = makeFakeMember(guild, { id: '777777777777777777' });
  const guildId = guild.id;
  const config = buildDefaultLucaConfig();
  config.channels = computeServerMapping(guild).channels;
  config.moderation.escalation = [{ strikes: 1, action: 'ban', durationMinutes: 0, requireConfirmation: true }];
  await saveLucaConfig(client, guildId, config);
  const msg = makeFakeMessage(guild, member, 'join discord.gg/evilcode now');
  await handleAutomod(msg, client);
  const pending = await getPending(client, guildId);
  assert.ok(pending.some((p) => p.type === 'automod_ban' && p.status === 'pending'));
  const violations = await getViolations(client, guildId, member.id);
  assert.equal(violations.at(-1).action, 'ban_pending');
  resetAutomodMemory();
});

await test('join tracking and raid detection flag a join burst without punishing', async () => {
  resetAutomodMemory();
  const guild = makeFakeGuild();
  const client = makeFakeClient(guild);
  const guildId = guild.id;
  const config = buildDefaultLucaConfig();
  config.channels = computeServerMapping(guild).channels;
  config.moderation.rules.raid.joinsPerMinute = 2;
  await saveLucaConfig(client, guildId, config);

  const newUser = { id: '888888888888888888', tag: 'New#0001', bot: false, createdTimestamp: Date.now() - 3600000 };
  const member = {
    id: newUser.id, guild, client, user: newUser, displayName: 'New',
    roles: { cache: new Collection(), add: async () => {} },
    joinedTimestamp: Date.now(),
  };
  await handleMemberJoin(client, member);
  await handleMemberJoin(client, member);
  await handleMemberJoin(client, member);
  const updated = await getLucaConfig(client, guildId);
  assert.equal(updated.moderation.raid.active, true, 'raid mode should activate after threshold joins');
  resetAutomodMemory();
});

await test('join stats count new members in the window', () => {
  const guild = makeFakeGuild();
  const member = makeFakeMember(guild, { id: '121212121212121212' });
  member.joinedTimestamp = Date.now() - 2 * 86400000;
  const stats = computeJoinStats(guild, 7);
  assert.equal(stats.humans, 1);
  assert.equal(stats.days, 7);
  assert.equal(computeJoinStats(guild, 1).humans, 0);
});

await test('server snapshot lists permissions, roles and mapping without changing anything', () => {
  const guild = makeFakeGuild();
  const snapshot = buildServerSnapshot(guild);
  assert.equal(snapshot.mapping.missing.length, 0);
  assert.equal(snapshot.permissions.missing.length, 0);
  assert.ok(snapshot.roles.length >= 1);
});

if (failures.length > 0) {
  console.error(`\n${failures.length} test(s) FAILED, ${passed} passed`);
  for (const failure of failures) console.error(`- ${failure.name}: ${failure.error.stack}`);
  process.exit(1);
}
console.log(`\nALL ${passed} SELF-TESTS PASSED`);
