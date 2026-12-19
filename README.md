# LUCA FX Bot

The community management and automation bot for the **LUCA FX Discord server**.

It is built on the existing TitanBot code base (discord.js v14, PostgreSQL, Node.js 20+). All working TitanBot modules are kept (moderation, tickets, welcome, leveling, logging, verification, giveaways, etc.). A new LUCA FX layer adds:

- First-time setup wizard (`/setup`) that matches the real server channels by live name/ID (nothing is created or renamed without a button press).
- Full AutoMod engine (spam, flood, repeated messages, invites, links, mention spam, profanity, caps, new accounts, raid detection, lockdown, escalation ladder, appeals, moderator confirmation for bans).
- Persistent automation scheduler (daily movie recommendations, trailer drops, discussions, weekly polls, highlights, event announcements, streaming schedule, channel prompts, quiet hours, approval mode, duplicate prevention).
- Google Gemini AI assistant for members and for natural-language admin commands (with confirmation buttons and a strict action whitelist).
- Movie tools (`/movie`, `/recommend`), events/watch parties (`/event`), suggestions (`/suggest`), profiles (`/profile`), safe role management (`/role`), go-live posts (`/golive`).

---

## 1. What was analyzed and fixed in the existing project

| Area | Finding | What was done |
| --- | --- | --- |
| Architecture | Node.js ESM, discord.js v14.26, Express web server, PostgreSQL with memory fallback, commands loaded from `src/commands`, events from `src/events`, components from `src/interactions` | Kept. Added `src/services/luca/*`, `src/commands/Luca/*`, `src/interactions/{buttons,modals}/luca/*` |
| Brand | Bot was "TitanBot", presence said "stalking" | Renamed to LUCA FX Bot, presence and default embed footer now LUCA FX |
| Server mismatch | No channel/role mapping for the LUCA FX server | Added `SERVER_TEMPLATE` with all 8 categories and 64 channels from the screenshots, matched at runtime against the live guild (emoji-safe name matching, category-aware) |
| Slash command limit | Original bot already had 99 top-level commands. Discord allows 100. Adding new commands would silently drop commands | Loader now skips the legacy `Economy` category by default (`LUCA_DISABLED_CATEGORIES=Economy`), leaving 96 commands in scope. Loader validates limits |
| Missing `/setup`, `/config`, `/status` | Original had `configwizard`, `commands`, `stats` but no LUCA setup wizard, no `/config`, no `/status` | Added `/setup`, `/config`, `/status` and protected them from being disabled |
| Moderation | Manual commands existed, but no AutoMod, no raid/lockdown, no escalation, no appeals | Added `src/services/luca/automod.js` and `/automod`, `/modlogs`, `/appeal` |
| Automation | Only birthday/giveaway/counter cron jobs existed | Added persistent scheduler (`src/services/luca/scheduler.js`) with lease, job state, history dedupe, quiet hours, approval queue |
| AI | None | Added Gemini REST client (`src/services/luca/gemini.js`), member assistant and admin action engine (`src/services/luca/ai.js`) |
| Persistence | PostgreSQL key-value layer existed and was used for all guild data | LUCA settings live under `guild:{guildId}:luca:*` keys in the same database, so they survive Railway restarts |
| Deployment | Dockerfile + `npm start` already worked; startup failed if optional keys were missing? No, only Discord/Postgres are required | Added `LUCA_DRY_RUN` smoke mode, `/health` details for scheduler/AI, graceful scheduler shutdown, Docker healthcheck |

---

## 2. Quick start

```bash
npm ci --omit=dev        # install locked dependencies
cp .env.example .env     # fill DISCORD_TOKEN, CLIENT_ID, DATABASE_URL / POSTGRES_*
npm run validate         # offline: loads every command + interaction, checks Discord limits
npm run test:luca        # offline: 24 self-tests (AutoMod, scheduler, AI validation, mapping)
npm start                # start the bot
```

Local smoke test without Discord:

```bash
LUCA_DRY_RUN=true NODE_ENV=development PORT=3999 node src/app.js
# open http://127.0.0.1:3999/health
```

In the Discord server (after the bot is online):

1. Run `/setup` as an administrator.
2. Press **1. Apply mapping & save** (maps the screenshot channels to their real IDs; nothing is created).
3. Press **2. Create missing roles** (creates only missing LUCA roles, never Administrator, never duplicates).
4. Press **3. Finish setup** (saves mod log channel, welcome messages, auto role, level-up channel, timezone).
5. Run `/status` to confirm database = persistent, scheduler = running.
6. Run `/automod view`, then `/automod dryrun enabled:true` and post a test invite/spam message to see flag-only logs. Turn dry run off when ready.
7. Run `/config knowledge rules` to give the AI your real rules. Run `/ai test` when `GEMINI_API_KEY` is set.

---

## 3. First-time Discord setup

1. **Developer Portal → your application → Bot**
   - Enable **Message Content Intent** (required for AutoMod, prefix commands, AI chat).
   - Enable **Server Members Intent** (welcome, auto roles, raid detection, join stats).
2. **OAuth2 → URL Generator**: scopes `bot`, `applications.commands`.
3. Invite the bot with the permissions below. Move the bot role above the roles it should manage (Moderator, VIP, etc.).
4. Add the bot to Railway, then run `/setup` in your server.

### Required Gateway Intents and why

| Intent | Why LUCA FX needs it |
| --- | --- |
| Guilds | Channels, roles, members cache, slash commands |
| Guild Members | Welcome, auto roles, raid detection, join stats, level rewards |
| Guild Messages | AutoMod, prefix commands, AI replies |
| Message Content | Read message text for AutoMod/profanity/links and AI questions |
| Guild Message Reactions | Reaction roles, suggestions voting |
| Direct Messages | Appeals, moderation DMs, setup wizard DMs, AI |
| Guild Voice States | Join-to-create rooms, music, voice features |
| Guild Bans | Ban/unban, ban audit |

### Recommended bot permissions and why

| Permission | Why |
| --- | --- |
| View Channels | Resolve and read channels |
| Send Messages | Automation posts, welcome, AI replies |
| Embed Links | Movie/trailer/event embeds, logs, tickets |
| Attach Files | Ticket transcripts |
| Read Message History | Tickets, AI context, moderation review |
| Manage Messages | Delete spam, invite spam, suspicious links |
| Moderate Members | Timeouts from escalation |
| Kick Members | Escalation kick and `/kick` |
| Ban Members | Escalation ban (confirmed), `/ban` |
| Manage Roles | Role creation, verification, level rewards, VIP/role assignment |
| Manage Channels | Ticket channels, reversible lockdown overrides |
| Add Reactions | Reaction roles, suggestion voting |

Administrator is **not** required. The bot never creates roles with Administrator and refuses to manage roles at or above its own highest role.

---

## 4. Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Bot token (Railway secret) |
| `CLIENT_ID` | Yes | Application ID for slash command registration |
| `DATABASE_URL` or `POSTGRES_URL` | Yes in production | PostgreSQL connection (Railway Postgres plugin provides it). Without it the bot falls back to memory and loses data on restart |
| `POSTGRES_*` | Alt. | Host/port/user/password/db form if not using a URL |
| `GEMINI_API_KEY` | No | Google Gemini API key. AI features gracefully disable when absent |
| `GEMINI_MODEL` | No | Default `gemini-2.5-flash`. Fallbacks: `GEMINI_FALLBACK_MODELS` |
| `TMDB_API_KEY` | No | TMDb v3 key or v4 read token. Adds real posters, ratings, release dates, trailers |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | No | Automatic Twitch go-live checks for configured creators |
| `GUILD_ID` | No | Reference only |
| `OWNER_IDS` | No | Comma-separated user IDs with owner bypass |
| `NODE_ENV` | Yes (Railway) | `production` enables startup validation |
| `LOG_LEVEL`, `LOG_TO_FILE` | No | Logging |
| `PORT`, `WEB_HOST` | No | Health web server (Railway sets `PORT`) |
| `LUCA_DISABLED_CATEGORIES` | No | Default `Economy`. Legacy categories skipped at load time |
| `LUCA_DRY_RUN` | No | `true` starts without Discord login (smoke test only) |
| `AUTO_MIGRATE` | No | Default true; runs schema bootstrap/migrations on startup |

Never put keys in files or GitHub. On Railway use **Variables** (secrets).

---

## 5. Commands

### New LUCA FX commands (category `Luca`)

| Command | Who | What it does |
| --- | --- | --- |
| `/setup` | Admin (Manage Server) | Interactive wizard: permission check, live server inspection, channel/category mapping preview, safe role creation, finish setup. Idempotent |
| `/config view` | Admin | Full configuration overview |
| `/config feature` | Admin | Enable/disable feature, set channel, time, frequency, interval, weekdays, approval mode, timezone, quiet hours |
| `/config channel` | Admin | Set destination channel for one feature |
| `/config timezone` | Admin | Server timezone (default `Africa/Addis_Ababa`) |
| `/config modlog` | Admin | Set staff-only moderation log channel |
| `/config welcome` | Admin | Welcome enable/channel/message/auto-role |
| `/config role` | Admin | Map an existing role or safely create a LUCA role |
| `/config ai` | Admin | AI switches, AI chat channel, model override, system prompt |
| `/config knowledge rules / faq / lucafx / tutorial / list / clear` | Admin | Controlled knowledge base the AI may use |
| `/config reset` | Admin | Reset LUCA settings (needs `confirm:true`) |
| `/status` | Admin | Bot, database, scheduler, setup, AutoMod, AI status |
| `/automod view / toggle / dryrun / escalation / remove_step / reset_escalation / lockdown / raidmode / rule / allow_invite / allow_domain / exempt_role / exempt_channel / profanity / ai_review` | Mods (lockdown/raid: admins) | Full AutoMod configuration and emergency controls |
| `/modlogs user / recent / case / pending / appeals / appeal` | Mods | Moderation history, cases, pending AutoMod bans, appeals |
| `/schedule list / set / preview / run_now / timezone` | Admin | Automation scheduler management |
| `/movie search / info / recommend` | Everyone / staff for recommend | TMDb or curated movie lookup and manual post |
| `/recommend` | Everyone | Movie recommendation by optional genre/mood |
| `/ai ask` | Everyone | Private question to the LUCA FX assistant |
| `/ai admin` | Admin | Natural-language admin instruction with preview + confirm button |
| `/ai status / settings / test / reset_limits` | Everyone / Admin | AI status and controls |
| `/announce` | Admin | Formatted announcement to mapped announcements channel |
| `/event create / list / cancel / remind / participants` | Admin/Mods / everyone list | Events, watch parties, reminders, registration |
| `/suggest` | Everyone | Suggestion posted to `server-feedback` with voting reactions |
| `/profile` | Everyone | Level, XP, rank, events, roles |
| `/role add / remove / create / delete / list` | Manage Roles / Admin for create+delete | Safe role management with hierarchy checks |
| `/appeal` | Everyone | Appeal a moderation action (also available as DM button) |
| `/golive` | Staff/Mods | Go-live announcement with link button |

### Preserved TitanBot commands (96 commands in slash scope)

Moderation: `/ban`, `/unban`, `/kick`, `/timeout`, `/untimeout`, `/warn`, `/warnings`, `/cases`, `/usernotes`, `/purge`, `/lock`, `/unlock`, `/say`, `/dm`, `/massban`, `/masskick`.
Tickets: `/ticket`, `/claim`, `/close`, `/priority`. Welcome: `/welcome`, `/greet`, `/goodbye`, `/autorole`. Leveling: `/level`, `/rank`, `/leaderboard`, `/leveladd`, `/levelremove`, `/levelset`. Verification: `/verify`, `/verification`, `/autoverify`. Logging: `/logging`. Reaction roles: `/reactroles`. Tools/Utility: `/poll`, `/countdown`, `/embedbuilder`, `/report`, `/serverinfo`, `/userinfo`, `/help`, `/ping`, `/stats`, `/uptime`, `/commands`, `/configwizard`, `/birthday`, `/gcreate`, `/gend`, `/greroll`, `/gdelete`, `/serverstats`, `/jointocreate`, `/welcome`, music (`/play`, `/music`, `/queue`, `/nowplaying`, `/join`), fun (`/count`, `/fight`, `/flip`, `/roll`), search, tools. Economy commands are present but skipped by default to respect Discord's 100-command limit.

---

## 6. Feature summary

### Setup and mapping
- Reads the live guild: categories, text/voice channels, roles, bot permissions.
- Matches the 64 screenshot channels and 8 categories with emoji-safe normalized names, disambiguated by category.
- Shows a preview and changes nothing until an admin presses a button.
- Never creates, renames or deletes channels. Creating missing roles is a separate button and is idempotent.
- Re-running `/setup` reuses existing IDs and roles.

### AutoModeration (`src/services/luca/automod.js`)
- Spam/flood (N messages in X seconds), duplicate messages, mention spam (users/roles/@everyone), Discord invites (with allowlist and own-server allowance), shortened links, suspicious/scam links (IP hosts, punycode, fake nitro/steam patterns), profanity (editable list), excessive caps, new-account flagging.
- Escalation ladder per strike count inside a window (default 168h): 1 warn, 3 timeout 60m, 5 kick, 7 ban **with moderator confirmation**. Fully configurable.
- Strike counts, actions, and errors are recorded in `guild:{id}:luca:violations:{userId}` and as moderation cases.
- AutoMod removes the offending message when it has Manage Messages, DMs the member with an Appeal button, and logs to the mod log channel.
- **Dry run**: detects, logs, and projects the action without deleting or punishing. Dry-run records never count as real strikes.
- **Raid detection**: join bursts in 60s enable raid mode (30 min), flag new accounts, make invite/link spam high severity.
- **Lockdown**: state-only or reversible @everyone Send Messages lock (previous overwrites stored and restored).
- **AI review**: optional classifier that only posts a flag with confidence >= 0.85 to the mod log. AI never deletes or punishes.
- **Pending bans**: appear in `/modlogs pending` with Confirm/Deny buttons; only moderators with Ban Members can confirm.

### Automation scheduler (`src/services/luca/scheduler.js`)
Features (all configurable: enable, channel, time, timezone, frequency daily/weekly/interval, quiet hours, approval mode, catch-up window):
`movie_recommendation` (daily 18:00), `trailer_drop` (daily 12:00), `movie_discussion` (daily 10:00), `poll_of_the_week` (Mon 09:00), `community_highlight` (Sat 17:00), `event_announcement` (Wed 15:00), `streaming_schedule` (Sun 18:00), `conversation_starter` (every 2 days 16:00), `introduction_prompt` (Fri 11:00), `creative_prompt` (Thu 13:00), `gaming_prompt` (Tue 16:00), `tech_tip` (Sun 12:00), `tutorial_share` (off by default), `rules_reminder` (off by default).

Reliability:
- Persistent job state (`guild:{id}:luca:jobs`) records the last handled slot. A restart in the same slot does not repost.
- History (`guild:{id}:luca:history`) dedupes movies, trailers, polls, questions, tutorials and announcements.
- A 90-second DB lease prevents two instances from running jobs at the same time.
- Missed slots outside the catch-up window are marked `missed` (no spam burst after downtime).
- Quiet hours (default 23:00-07:00 per feature) and a global hourly post budget (default 6).
- `requireApproval: true` sends a preview to the staff channel with Approve/Skip buttons.
- `LUCA_DRY_RUN=true` or `/automod dryrun enabled:true` stops all posting.
- Event reminders: automatic at 60 and 10 minutes before start and at start time, with Join/Leave buttons.
- Events/watch parties: `/event create`, registrations stored per event, counts on the embed.
- Twitch go-live polling every 5 minutes when `TWITCH_CLIENT_ID/SECRET` and creators are configured; manual `/golive` works without any Twitch key.

### Movie content
- With `TMDB_API_KEY`: live popular/top-rated/now-playing picks, posters, genres, TMDb rating, runtime, release date, official YouTube trailer. No value is invented.
- Without TMDb: a curated list with title, year, genres and a short description only. No rating is shown. Trailer drops skip.
- Discussion questions and poll topics use Gemini when configured, with deduped template pools as fallback.

### Gemini AI
- Official Gemini REST API (`x-goog-api-key` header). Key from `GEMINI_API_KEY` only. Never logged, never echoed.
- Model from `/config ai model` or `GEMINI_MODEL`; automatic fallback list when a model is missing or unavailable. Handles 429, 5xx, timeouts, blocked prompts and invalid keys with friendly messages.
- Member chat: mention the bot, reply to it, or use the configured AI chat channel (`/config ai chat_channel`). Rate limits: per user per minute and per guild per day.
- Knowledge: live channel directory, active automations, and admin-maintained rules, FAQ, LUCA FX info, tutorials. Edit with `/config knowledge`.
- Admin actions (whitelist): `create_role`, `delete_role`, `set_feature_channel`, `set_feature_enabled`, `set_feature_time`, `set_feature_frequency`, `post_announcement`, `create_poll`, `schedule_event` (mutating, require preview + Confirm button), `get_joins`, `explain_warning`, `get_status` (read-only).
- Every action is re-validated in code (`validateAdminAction`) and re-checks that the clicker is an admin. The AI cannot run code, SQL, shell commands, or arbitrary Discord API calls. It cannot bypass permissions.
- When Gemini is not configured, a rule-based interpreter still handles the documented example requests (`Create a new VIP role`, `Disable automatic movie recommendations`, `Change the movie recommendation channel to #...`, `Post an announcement about ...`, `How many people joined this week?`, `Explain why @member received a warning`).

### Member features
- Welcome messages (existing TitanBot pipeline configured by `/setup`), auto member role, onboarding message.
- Leveling and level rewards with `/level-up-rewards` channel; `/profile` and `/rank`.
- Tickets (`/ticket` existing), `/report`, `/suggest`, `/appeal`, bug reports via existing report system.
- Events/contests/tournaments storage, registration, reminders, winners/participants (`/event participants`).
- `/poll` (existing), native Discord polls from the scheduler and AI, movie lookup, `/recommend`, leaderboards.

---

## 7. Database and persistence

- Primary store: PostgreSQL (`pg`), configured through `DATABASE_URL` / `POSTGRES_URL` / `POSTGRES_*`. Tables and schema version are managed by the existing migration runner (`AUTO_MIGRATE=true` on startup; scripts `npm run migrate:check`, `npm run migrate:status`, `npm run backup:db`).
- LUCA keys: `guild:{guildId}:luca:config` (settings), `:jobs` (scheduler slots), `:history` (posted content), `:events`, `:violations:{userId}`, `:appeals`, `:joins`, `:pending`, `luca:scheduler:lease`, `guild:{id}:luca:aiusage:{YYYY-MM-DD}`. They are stored in the existing `temp_data` table as JSON and survive restarts.
- Guild config, warnings, cases, levels, tickets, welcome config, reaction roles, giveaways keep using their existing tables.
- If PostgreSQL is unreachable, the bot starts in degraded memory mode and `/status` warns that data will not persist. In production, startup validation requires Postgres variables.

---

## 8. Railway deployment guide

1. **Create the project**: Railway → New Project → Deploy from GitHub → pick your bot repository (the one you push to).
2. **Add PostgreSQL**: in the project, press **+ New → Database → PostgreSQL**. Railway creates `DATABASE_URL`.
3. **Link the variables to the bot service**: bot service → **Variables** → add:
   - `DISCORD_TOKEN` = your bot token (secret)
   - `CLIENT_ID` = application ID
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL }}` (reference the Postgres service)
   - `NODE_ENV` = `production`
   - `GEMINI_API_KEY` = your Gemini key (optional, secret)
   - `TMDB_API_KEY` = your TMDb key (optional, secret)
   - `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` (optional)
   - Leave `PORT` unset (Railway provides it) or set `PORT=3000`; the bot listens on Railway's port.
4. **Start command**: `npm start` (from `package.json`). Build/install is `npm ci --omit=dev` (Dockerfile does this automatically if Railway builds the Dockerfile; Nixpacks also reads `package.json`).
5. **Deploy**: Railway redeploys automatically on every push to the connected branch. Manual: **Deployments → ⋯ → Redeploy**.
6. **Verify**:
   - **Deployments → View Logs**: look for `✅ Database Status: postgresql`, `ONLINE ✅ | 96 commands loaded`, `Loaded events`, `Handlers loaded`.
   - Open `https://<your-service>.up.railway.app/health`: `"database":{"degraded":false}` and `"luca":{"geminiConfigured":true}`.
   - In Discord `/status`: Database = postgresql, Scheduler running = yes, Setup completed = yes.
   - Slash commands can take up to ~1 hour to appear globally after the first deploy.
7. **Common problems**:
   - `DATABASE running in DEGRADED mode`: `DATABASE_URL` is missing or wrong service referenced. Use a variable reference; redeploy.
   - `Bot configuration errors` in logs: missing `DISCORD_TOKEN`, `CLIENT_ID` or Postgres vars in production.
   - Slash commands missing: wait up to 1 hour, re-invite with `applications.commands` scope, check `CLIENT_ID` is the Application ID.
   - Missing permissions / role too high: move the bot role above the roles it manages. `/setup` lists missing permissions.
   - AI says not configured: add `GEMINI_API_KEY`, redeploy, run `/ai test`.
   - Two instances: Railway should run 1 replica. The scheduler lease also blocks double posting.
   - Duplicate posts after redeploy: should not happen (persisted slots + history). If you want to force a post use `/schedule run_now`.
8. **Restart**: Deployments → Redeploy, or change a variable (triggers restart). Data stays in Postgres.

---

## 9. Update your GitHub repository

Run these in the project folder (the folder that contains this `README.md`):

```bash
# 1. Open the project folder
cd path/to/your/bot-repo

# 2. Check your remote points to your repository
git remote -v

# 3. Check what changed
git status
git diff --stat

# 4. Review important changes (optional)
git diff -- src/app.js src/events/messageCreate.js

# 5. Add all changes (no .env or secrets are included; .gitignore blocks them)
git add .

# 6. Commit
git commit -m "Upgrade bot for LUCA FX: setup wizard, AutoMod, scheduler, Gemini AI, docs"

# 7. Push to your existing repository branch (usually main)
git push origin HEAD
```

If the ZIP was extracted over your repo and git shows nothing changed, you are in the wrong folder: run `git status` in the folder that contains `.git`, `src/`, and `package.json`.
Make sure `.env` is **not** staged (`git status` must not list `.env`). If it is, run `git rm --cached .env` and keep it ignored.
Railway receives the push automatically and deploys the new version when the GitHub integration is connected to that branch.

---

## 10. Testing checklist

Automated checks that pass in this workspace:

- `npm run validate`: all modules load; 96 slash commands (limit 100); descriptions/options within Discord limits; 71 interaction handlers loaded.
- `npm run test:luca`: 24 self-tests passed — config defaults/timezone, screenshot-channel matching, feature-channel resolution, config persistence and deep merge, AutoMod rules (invite allowlist, shorteners, suspicious links, mentions, caps, profanity, flood, duplicate), escalation ladder and expiry, Addis Ababa timezone and quiet hours, scheduler due/missed/already/interval logic, AI action whitelist validation, rule-based admin interpreter, Gemini fallback without a key, movie/poll/starter content generation without TMDb/AI, AutoMod end-to-end with dry run and real warning, scheduler single post + no duplicate on second tick, dry run and approval mode + approve posting, pending AutoMod ban confirmation, join tracking/raid mode, join stats, server snapshot.
- Dry-run startup (`LUCA_DRY_RUN=true node src/app.js`): bot loads 96 commands, all events/buttons/modals, `/health` returns healthy, SIGTERM shutdown is graceful.

Manual tests required on your real Discord server (I cannot access your Discord or Railway):

1. Invite the bot, run `/setup`, verify the overview matches your server, press all three steps, run `/setup` again and confirm no duplicates.
2. `/status`: database postgresql, scheduler running, setup yes.
3. `/automod dryrun enabled:true`, post an invite link and a spam burst from a test account; check the mod log shows dry-run entries and nothing was deleted. Then turn dry run off and repeat with a test account: message deleted, warning given, DM with appeal button.
4. `/modlogs user` shows the warning; `/appeal` from the test account creates an appeal; resolve with `/modlogs appeal`.
5. `/automod escalation strikes:1 action:ban require_confirmation:true` on a test account: `/modlogs pending` shows buttons; confirm bans only after clicking.
6. `/config channel feature:movie_recommendation channel:#...`; `/schedule preview` then `/schedule run_now`; check the post, then confirm no second post after bot restart.
7. `/event create title:Test start:<future time>`; check registration buttons, `/event participants`, and automatic reminders.
8. `/ai ask question:How do I join a watch party?` and `/ai admin request:Create a new VIP role` (confirm button), then check `/ai admin request:How many people joined this week?`.
9. `/golive`, `/suggest`, `/profile`, `/role add|remove`, `/ticket setup`.

---

## 11. Limitations and optional keys

- **TMDb key not set**: no live ratings/posters/trailers; movie posts come from a curated list without ratings; trailer drops skip.
- **Gemini key not set**: member AI and AI admin interpretation are disabled; rule-based admin parsing still works; all automation and moderation work normally.
- **Twitch keys not set**: automatic go-live polling is off; `/golive` works.
- **No YouTube/Spotify streaming API**: trailer links come from TMDb official trailer entries; go-live is Twitch or manual.
- **Join statistics** use Discord's member cache (`joinedTimestamp`). If the cache is incomplete the bot reports that instead of guessing.
- **Community highlights** only feature XP leaders and contest participants who are still in the server and not opted out; no private content is posted automatically.
- **Legacy Economy** commands are skipped by default because of Discord's 100 command limit. Set `LUCA_DISABLED_CATEGORIES=` (empty) to load them if you remove other commands.
- **Music** needs Lavalink nodes (existing TitanBot behaviour) and is unrelated to LUCA automation.
- **Global slash commands** can take up to an hour to appear after first registration; restarting the bot re-registers them.
- Slash command registration and actual Discord interactions were not executed here because there is no Discord token or server access in this workspace.

---

## 12. Project layout (new files)

```
src/config/luca.js                     Brand, screenshot server template, feature definitions, defaults
src/services/luca/store.js             Persistent LUCA config/history/jobs/events/appeals/violations
src/services/luca/channels.js          Live server discovery, emoji-safe channel matching, resolution
src/services/luca/permissions.js       Admin/moderator/staff/VIP and hierarchy helpers
src/services/luca/gemini.js            Gemini REST client, model fallback, error handling
src/services/luca/knowledge.js         Server knowledge prompt for the AI
src/services/luca/ai.js                Member chat, admin intent interpretation, confirmed action executor
src/services/luca/automod.js           AutoMod rules, escalation, raid, lockdown, appeals, pending bans
src/services/luca/media.js             TMDb client + curated movie/prompt pools
src/services/luca/events.js            Event/watch party storage and embeds
src/services/luca/engagement.js        Content generators for all automation features
src/services/luca/scheduler.js         Persistent scheduler, reminders, Twitch polling, approvals
src/commands/Luca/                     setup, config, status, automod, modlogs, schedule, movie, recommend,
                                       ai, announce, event, suggest, profile, role, appeal, golive
src/commands/Luca/modules/lucaUi.js    Shared command helpers and setup steps
src/interactions/buttons/luca/         setup, aiConfirm, approve, modConfirm, appeal, watchparty
src/interactions/modals/luca/          appealModal
scripts/validate-commands.js           Offline command/handler validation
scripts/luca-selftest.js               Offline self-tests
```

Modified existing files: `src/app.js`, `src/config/bot.js`, `src/config/commands/commandCategories.js`, `src/events/messageCreate.js`, `src/events/guildMemberAdd.js`, `src/events/ready.js`, `src/handlers/loaders/commandLoader.js`, `package.json`, `.env.example`, `Dockerfile`, `README.md`.

## License

MIT (same as the original TitanBot project). Original TitanBot credits remain in `LICENSE` and `CONTRIBUTING.md`.
