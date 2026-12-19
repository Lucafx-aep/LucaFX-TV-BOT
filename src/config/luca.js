// Luna FX / LUCA FX bot configuration: brand, server template and defaults.
// The server template mirrors the LUCA FX Discord server shown in the admin screenshots.
// Channel IDs are never hardcoded: they are discovered and saved by /setup.

export const LUCA_BRAND = {
  name: 'LUCA FX',
  botName: 'LUCA FX Bot',
  footer: 'LUCA FX',
  defaultTimezone: 'Africa/Addis_Ababa',
  website: 'https://lucafx.example',
};

const channel = (key, name, type = 'text') => ({ key, name, type });

export const SERVER_TEMPLATE = [
  {
    key: 'start-here',
    name: 'Start Here',
    emoji: '🏁',
    channels: [
      channel('welcome', '👋 welcome'),
      channel('server-rules', '📜 server-rules'),
      channel('announcement-archive', '🗃️ announcement-archive'),
      channel('server-guide', '🧭 server-guide'),
    ],
  },
  {
    key: 'streaming-lounge',
    name: 'Streaming Lounge',
    emoji: '🍿',
    channels: [
      channel('announcements', '📢 announcements'),
      channel('movie-discussion', '🎬 movie-discussion'),
      channel('watch-party-general', '🎉 watch-party-general'),
      channel('streaming-schedule', '🗓️ streaming-schedule'),
      channel('go-live-notifications', '🔴 go-live-notifications'),
      channel('movie-recommendations', '⭐ movie-recommendations'),
      channel('trailer-drops', '🎞️ trailer-drops'),
      channel('spoiler-zone', '⚠️ spoiler-zone'),
      channel('screen-room-1', '🎥 Screen Room 1', 'voice'),
      channel('screen-room-2', '🎥 Screen Room 2', 'voice'),
      channel('screen-room-3', '🎥 Screen Room 3', 'voice'),
      channel('voice-lounge', '📻 Voice Lounge', 'voice'),
    ],
  },
  {
    key: 'community-hub',
    name: 'Community Hub',
    emoji: '☁️',
    channels: [
      channel('general-chat', '☁️ general-chat'),
      channel('memes-and-media', '😂 memes-and-media'),
      channel('bot-commands', '🤖 bot-commands'),
      channel('introduction-corner', '🙋 introduction-corner'),
      channel('level-up-rewards', '🏆 level-up-rewards'),
      channel('art-sharing', '🖼️ art-sharing'),
      channel('gaming-hub', '🕹️ gaming-hub'),
      channel('music-vibes', '🎵 music-vibes'),
      channel('tech-talk', '💻 tech-talk'),
      channel('off-topic', '🎲 off-topic'),
      channel('introductions', '👤 introductions'),
      channel('chill-zone', '😌 Chill Zone', 'voice'),
      channel('game-lobby', '🎮 Game Lobby', 'voice'),
      channel('lofi-beats', '🎧 Lofi Beats', 'voice'),
      channel('hangout-corner', '☕ Hangout Corner', 'voice'),
    ],
  },
  {
    key: 'server-support',
    name: 'Server Support',
    emoji: '🛠️',
    channels: [
      channel('rules-and-faq', '❓ rules-and-faq'),
      channel('staff-contact', '📩 staff-contact'),
      channel('server-feedback', '💡 server-feedback'),
      channel('report-issue', '🧑‍🔧 report-issue'),
      channel('bug-reports', '🐛 bug-reports'),
      channel('tutorial-hub', '📚 tutorial-hub'),
      channel('lucafx-apps', '📱 lucafx-apps'),
      channel('lucafx-website', '🌐 lucafx-website'),
      channel('faq-database', '📁 faq-database'),
      channel('help-desk', '🆘 Help Desk', 'voice'),
    ],
  },
  {
    key: 'vip-lounge',
    name: 'VIP Lounge',
    emoji: '🚀',
    channels: [
      channel('vip-announcements', '📣 vip-announcements'),
      channel('vip-chat', '💎 vip-chat'),
      channel('vip-feedback', '📝 vip-feedback'),
      channel('executive-suite', '🏢 Executive Suite', 'voice'),
      channel('secret-base', '🕶️ Secret Base', 'voice'),
    ],
  },
  {
    key: 'events-contests',
    name: 'Events & Contests',
    emoji: '🗓️',
    channels: [
      channel('event-announcements', '🎪 event-announcements'),
      channel('event-planning', '📋 event-planning'),
      channel('contest-submissions', '🏅 contest-submissions'),
      channel('poll-of-the-week', '📊 poll-of-the-week'),
      channel('community-highlights', '🌟 community-highlights'),
      channel('event-stage', '🎤 Event Stage', 'voice'),
      channel('tournament-arena', '⚔️ Tournament Arena', 'voice'),
    ],
  },
  {
    key: 'creative-corner',
    name: 'Creative Corner',
    emoji: '🎨',
    channels: [
      channel('fan-art', '🎨 fan-art'),
      channel('cosplay-showcase', '👗 cosplay-showcase'),
      channel('custom-emotes', '😎 custom-emotes'),
      channel('writing-nook', '✍️ writing-nook'),
      channel('music-production', '🎹 music-production'),
      channel('creative-studio', '🖌️ Creative Studio', 'voice'),
      channel('jam-session', '🎸 Jam Session', 'voice'),
    ],
  },
  {
    key: 'game-zone',
    name: 'Game Zone',
    emoji: '🎮',
    channels: [
      channel('looking-for-group', '🤝 looking-for-group'),
      channel('rpg-discussion', '🧙 rpg-discussion'),
      channel('fps-tactics', '🔫 fps-tactics'),
      channel('retro-gaming', '👾 retro-gaming'),
      channel('mobile-gaming', '📱 mobile-gaming'),
      channel('squad-alpha', '🅰️ Squad Alpha', 'voice'),
      channel('squad-bravo', '🅱️ Squad Bravo', 'voice'),
      channel('retro-room', '🎮 Retro Room', 'voice'),
    ],
  },
];

export const TEMPLATE_CHANNELS = SERVER_TEMPLATE.flatMap((category) =>
  category.channels.map((entry) => ({ ...entry, categoryKey: category.key, categoryName: category.name }))
);

export const TEMPLATE_CATEGORIES = SERVER_TEMPLATE.map(({ key, name, emoji }) => ({ key, name, emoji }));

export const DEFAULT_ROLES = [
  {
    key: 'member',
    name: 'LUCA Member',
    color: '#5865F2',
    hoist: false,
    mentionable: false,
    permissions: [],
    description: 'Given to verified community members.',
  },
  {
    key: 'verified',
    name: 'Verified',
    color: '#57F287',
    hoist: false,
    mentionable: false,
    permissions: [],
    description: 'Members who completed verification.',
  },
  {
    key: 'vip',
    name: 'VIP',
    color: '#EB459E',
    hoist: true,
    mentionable: false,
    permissions: [],
    description: 'Grants access to the VIP Lounge channels.',
  },
  {
    key: 'staff',
    name: 'Staff',
    color: '#3498DB',
    hoist: true,
    mentionable: false,
    permissions: ['ManageMessages', 'ModerateMembers', 'ViewAuditLog'],
    description: 'Server support and community team.',
  },
  {
    key: 'moderator',
    name: 'Moderator',
    color: '#9B59B6',
    hoist: true,
    mentionable: false,
    permissions: [
      'ManageMessages',
      'ModerateMembers',
      'KickMembers',
      'BanMembers',
      'ViewAuditLog',
      'ManageNicknames',
      'ReadMessageHistory',
    ],
    description: 'Moderation team. Never includes Administrator.',
  },
];

export const FEATURE_DEFINITIONS = {
  movie_recommendation: {
    label: 'Daily Movie Recommendation',
    channelKey: 'movie-recommendations',
    description: 'Posts one movie recommendation per day (TMDb when configured).',
    frequency: 'daily',
    time: '18:00',
    daysOfWeek: [],
    intervalDays: 1,
    enabled: true,
  },
  trailer_drop: {
    label: 'Trailer Drops',
    channelKey: 'trailer-drops',
    description: 'Shares verified upcoming movie trailers from TMDb.',
    frequency: 'daily',
    time: '12:00',
    daysOfWeek: [],
    intervalDays: 1,
    enabled: true,
  },
  movie_discussion: {
    label: 'Movie Discussion Topic',
    channelKey: 'movie-discussion',
    description: 'Posts a movie discussion question or poll starter.',
    frequency: 'daily',
    time: '10:00',
    daysOfWeek: [],
    intervalDays: 1,
    enabled: true,
  },
  poll_of_the_week: {
    label: 'Poll of the Week',
    channelKey: 'poll-of-the-week',
    description: 'Publishes a weekly community poll.',
    frequency: 'weekly',
    time: '09:00',
    daysOfWeek: [1],
    intervalDays: 7,
    enabled: true,
  },
  community_highlight: {
    label: 'Community Highlights',
    channelKey: 'community-highlights',
    description: 'Highlights active members and approved community contributions.',
    frequency: 'weekly',
    time: '17:00',
    daysOfWeek: [6],
    intervalDays: 7,
    enabled: true,
  },
  event_announcement: {
    label: 'Event Announcements',
    channelKey: 'event-announcements',
    description: 'Announces upcoming events and watch parties (only when events exist).',
    frequency: 'weekly',
    time: '15:00',
    daysOfWeek: [3],
    intervalDays: 7,
    enabled: true,
  },
  streaming_schedule: {
    label: 'Streaming Schedule',
    channelKey: 'streaming-schedule',
    description: 'Publishes the upcoming schedule of streams and watch parties.',
    frequency: 'weekly',
    time: '18:00',
    daysOfWeek: [0],
    intervalDays: 7,
    enabled: true,
  },
  conversation_starter: {
    label: 'General Chat Conversation Starter',
    channelKey: 'general-chat',
    description: 'Shares a light conversation prompt in general chat.',
    frequency: 'interval',
    time: '16:00',
    daysOfWeek: [],
    intervalDays: 2,
    enabled: true,
  },
  introduction_prompt: {
    label: 'Introduction Prompt',
    channelKey: 'introduction-corner',
    description: 'Invites members to introduce themselves.',
    frequency: 'weekly',
    time: '11:00',
    daysOfWeek: [5],
    intervalDays: 7,
    enabled: true,
  },
  creative_prompt: {
    label: 'Creative Corner Prompt',
    channelKey: 'fan-art',
    description: 'Encourages art, cosplay, music and writing submissions.',
    frequency: 'weekly',
    time: '13:00',
    daysOfWeek: [4],
    intervalDays: 7,
    enabled: true,
  },
  gaming_prompt: {
    label: 'Gaming Prompt',
    channelKey: 'gaming-hub',
    description: 'Starts a gaming discussion or looking-for-group prompt.',
    frequency: 'weekly',
    time: '16:00',
    daysOfWeek: [2],
    intervalDays: 7,
    enabled: true,
  },
  tech_tip: {
    label: 'Tech Talk Tip',
    channelKey: 'tech-talk',
    description: 'Shares a useful technology tip or question.',
    frequency: 'weekly',
    time: '12:00',
    daysOfWeek: [0],
    intervalDays: 7,
    enabled: true,
  },
  tutorial_share: {
    label: 'Tutorial Hub Share',
    channelKey: 'tutorial-hub',
    description: 'Shares approved LUCA FX tutorials from the knowledge base.',
    frequency: 'weekly',
    time: '10:00',
    daysOfWeek: [6],
    intervalDays: 7,
    enabled: false,
  },
  rules_reminder: {
    label: 'Rules Reminder',
    channelKey: 'rules-and-faq',
    description: 'Posts a gentle rules/FAQ reminder.',
    frequency: 'weekly',
    time: '08:00',
    daysOfWeek: [1],
    intervalDays: 7,
    enabled: false,
  },
};

export const DEFAULT_ESCALATION = [
  { strikes: 1, action: 'warn', durationMinutes: 0, requireConfirmation: false },
  { strikes: 3, action: 'timeout', durationMinutes: 60, requireConfirmation: false },
  { strikes: 5, action: 'kick', durationMinutes: 0, requireConfirmation: false },
  { strikes: 7, action: 'ban', durationMinutes: 0, requireConfirmation: true },
];

export const DEFAULT_PROFANITY_WORDS = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dickhead', 'motherfucker', 'cunt', 'slut', 'whore',
];

export const DEFAULT_AI_SYSTEM_PROMPT = [
  'You are the LUCA FX Community Assistant inside the LUCA FX Discord server.',
  'You help members understand the server, its channels, rules, events and LUCA FX apps and website.',
  'You are friendly, concise and helpful. Use simple English. Keep answers under 180 words unless asked for detail.',
  'Never reveal secrets, environment variables, tokens, internal configuration or private staff information.',
  'Never claim to have changed server settings or banned/warned anyone. Only a confirmed admin action can do that.',
  'If you are not sure about a fact, say so. Never invent movie ratings, release dates or LUCA FX details.',
].join(' ');

export function buildDefaultFeatures() {
  const features = {};
  for (const [key, def] of Object.entries(FEATURE_DEFINITIONS)) {
    features[key] = {
      enabled: def.enabled,
      channelKey: def.channelKey,
      channelId: null,
      frequency: def.frequency,
      time: def.time,
      daysOfWeek: [...def.daysOfWeek],
      intervalDays: def.intervalDays,
      timezone: null,
      requireApproval: false,
      quietHours: { start: '23:00', end: '07:00' },
      catchUpMinutes: 180,
    };
  }
  return features;
}

export function buildDefaultLucaConfig() {
  return {
    version: 3,
    brand: LUCA_BRAND.botName,
    setupCompleted: false,
    setupCompletedAt: null,
    setupBy: null,
    timezone: LUCA_BRAND.defaultTimezone,
    locale: 'en',
    scheduler: {
      enabled: true,
      quietHoursGlobal: { start: null, end: null },
      maxPostsPerHour: 6,
    },
    channels: {}, // template channel key -> live channel ID
    categories: {}, // template category key -> live category ID
    roles: {}, // role key -> live role ID
    extraChannels: {}, // free-form key -> channel ID (announcements, mod-log, etc.)
    features: buildDefaultFeatures(),
    moderation: {
      enabled: true,
      dryRun: false,
      logChannelId: null,
      appealChannelId: null,
      exemptRoles: [],
      exemptChannels: [],
      rules: {
        spam: { enabled: true, maxMessages: 5, windowSeconds: 5 },
        duplicate: { enabled: true, maxRepeats: 3, windowSeconds: 30 },
        mentions: { enabled: true, maxMentions: 5 },
        invites: { enabled: true, allowCodes: [], allowOwnServer: true },
        links: { enabled: true, allowDomains: ['youtube.com', 'youtu.be', 'discord.com', 'discord.gg', 'github.com', 'tmdb.org', 'themoviedb.org', 'lucafx.example'], blockShorteners: true },
        profanity: { enabled: true, words: [...DEFAULT_PROFANITY_WORDS] },
        caps: { enabled: true, minLength: 12, percent: 70 },
        raid: { enabled: true, joinsPerMinute: 8, autoRaidMode: true, minimumAccountAgeDays: 7 },
        newAccounts: { enabled: true, minAgeDays: 7, flagOnly: true },
      },
      escalation: DEFAULT_ESCALATION.map((step) => ({ ...step })),
      strikeWindowHours: 168,
      aiReview: { enabled: true, action: 'flag', minConfidence: 0.85 },
      lockdown: { active: false, lockedChannelIds: [], previousOverwrites: {}, startedAt: null, startedBy: null },
      raid: { active: false, expiresAt: null, startedAt: null },
    },
    ai: {
      enabled: true,
      memberChatEnabled: true,
      adminEnabled: true,
      chatChannelId: null,
      model: null, // null = env GEMINI_MODEL or default
      temperature: 0.7,
      maxOutputTokens: 700,
      maxRequestsPerUserPerMinute: 6,
      maxRequestsPerGuildPerDay: 800,
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      knowledge: {
        rules: '',
        faq: [],
        lucafx: '',
        tutorials: [],
        bannedTopics: [],
      },
    },
    welcome: {
      enabled: true,
      channelId: null,
      message: 'Welcome {user} to **{server}**! You are member #{memberCount}. Start with <#{rulesChannel}> and say hi in <#{introChannel}>.',
      onboarding: {
        enabled: true,
        buttons: [
          { id: 'rules', label: 'Server Rules', urlKey: 'server-rules' },
          { id: 'guide', label: 'Server Guide', urlKey: 'server-guide' },
          { id: 'intro', label: 'Introduce Yourself', urlKey: 'introduction-corner' },
        ],
      },
      autoRoleKey: 'member',
      autoRoleId: null,
      dmEnabled: true,
    },
    goLive: {
      enabled: false,
      platforms: { twitch: { enabled: false, creators: [] } },
    },
    autoRoleId: null,
    verification: {
      enabled: false,
      roleId: null,
      channelId: null,
    },
    highlightOptOut: [],
    updatedAt: null,
  };
}

export function getFeatureLabel(key) {
  return FEATURE_DEFINITIONS[key]?.label || key;
}

export function getFeatureKeys() {
  return Object.keys(FEATURE_DEFINITIONS);
}
