import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig, getHistory, appendHistory } from '../../services/luca/store.js';
import { resolveFeatureChannel } from '../../services/luca/channels.js';
import { generateFeatureContent } from '../../services/luca/engagement.js';
import { isModeratorMember } from '../../services/luca/permissions.js';
import {
  isTmdbConfigured, searchTmdbMovies, getTmdbMovieDetails, buildMovieEmbed, FALLBACK_MOVIES,
  pickMovieRecommendation, formatRuntime,
} from '../../services/luca/media.js';
import { EPHEMERAL } from './modules/lucaUi.js';

function fallbackSearch(query) {
  const q = String(query || '').toLowerCase().trim();
  return FALLBACK_MOVIES.filter((m) => m.title.toLowerCase().includes(q)).slice(0, 5);
}

export default {
  data: new SlashCommandBuilder()
    .setName('movie')
    .setDescription('Search movies, view movie details, or post the daily recommendation')
    .addSubcommand((sub) => sub.setName('search')
      .setDescription('Search for movies')
      .addStringOption((o) => o.setName('query').setDescription('Movie title').setRequired(true).setMaxLength(100)))
    .addSubcommand((sub) => sub.setName('info')
      .setDescription('Show movie details, rating and trailer link')
      .addStringOption((o) => o.setName('title').setDescription('Movie title').setRequired(true).setMaxLength(100)))
    .addSubcommand((sub) => sub.setName('recommend')
      .setDescription('Post a movie recommendation to the movie-recommendations channel (staff)')
      .addBooleanOption((o) => o.setName('ephemeral').setDescription('Only show me the result (default true)'))),

  category: 'Luca',

  async execute(interaction, config, client) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const deferred = await InteractionHelper.safeDefer(interaction, sub === 'recommend' ? EPHEMERAL : {});
    if (!deferred) return;

    try {
      if (sub === 'search') {
        const query = interaction.options.getString('query', true);
        if (isTmdbConfigured()) {
          const results = await searchTmdbMovies(query);
          if (results.length === 0) {
            return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No results', description: `TMDb returned no movies for **${query}**.`, color: 'info' })] });
          }
          const fields = results.map((movie, i) => ({
            name: `${i + 1}. ${movie.title}${movie.year ? ` (${movie.year})` : ''}`,
            value: `${movie.rating ? `TMDb rating ${movie.rating}/10. ` : ''}${(movie.overview || 'No synopsis available.').slice(0, 180)}`,
          }));
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: `Movie search: ${query}`, description: 'Use /movie info title:<name> for full details.', color: 'primary', fields })] });
        }
        const results = fallbackSearch(query);
        if (results.length === 0) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No results', description: `No curated movie matches **${query}**. Add TMDB_API_KEY for full movie search.`, color: 'info' })] });
        }
        return InteractionHelper.safeEditReply(interaction, {
          embeds: [createEmbed({
            title: `Movie search: ${query}`,
            description: 'Curated results (TMDb is not configured).',
            color: 'primary',
            fields: results.map((movie) => ({ name: `${movie.title} (${movie.year})`, value: `${movie.genres.join(', ')} - ${movie.overview.slice(0, 180)}` })),
          })],
        });
      }

      if (sub === 'info') {
        const title = interaction.options.getString('title', true);
        if (isTmdbConfigured()) {
          const results = await searchTmdbMovies(title);
          if (results.length === 0) {
            return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Movie not found', description: `TMDb found no movie for **${title}**.`, color: 'info' })] });
          }
          const details = await getTmdbMovieDetails(results[0].id);
          const embed = buildMovieEmbed(details, { title: 'Movie Info', footerNote: 'Data from TMDb' });
          const components = details.trailerUrl ? [{ type: 1, components: [{ type: 2, style: 5, label: 'Watch Trailer', url: details.trailerUrl }] }] : [];
          return InteractionHelper.safeEditReply(interaction, { embeds: [embed], components });
        }
        const match = fallbackSearch(title)[0] || FALLBACK_MOVIES.find((m) => m.title.toLowerCase() === title.toLowerCase());
        if (!match) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Movie not found', description: `Not in the curated list. Add TMDB_API_KEY for full lookup.`, color: 'info' })] });
        }
        const embed = buildMovieEmbed({ ...match, source: 'curated' }, { title: 'Movie Info', footerNote: 'Curated list (ratings and posters need TMDb)' });
        return InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
      }

      if (sub === 'recommend') {
        const lucaConfig = await getLucaConfig(client, guild.id);
        if (!isModeratorMember(interaction.member, config, lucaConfig)) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Permission needed', description: 'Only staff or moderators can post a recommendation.', color: 'error' })] });
        }
        const channel = resolveFeatureChannel(guild, lucaConfig, 'movie_recommendation');
        if (!channel) {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No channel', description: 'Map the movie-recommendations channel first with /setup or /config channel.', color: 'error' })] });
        }
        const history = await getHistory(client, guild.id);
        const content = await generateFeatureContent({ client, guild, config: lucaConfig, featureKey: 'movie_recommendation', slotKey: 'manual', history, feature: lucaConfig.features.movie_recommendation });
        if (!content) return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Nothing generated', description: 'Could not generate a movie recommendation right now.', color: 'error' })] });
        if (lucaConfig.moderation?.dryRun || process.env.LUCA_DRY_RUN === 'true') {
          return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Dry run is ON', description: `Dry run is enabled, nothing was posted. Preview: ${content.summary}`, color: 'warning' })] });
        }
        const message = await channel.send(content.payload);
        await appendHistory(client, guild.id, { feature: 'movie_recommendation', dedupeKey: content.dedupeKey, slotKey: `manual:${message.id}`, channelId: channel.id, messageId: message.id, posted: true, manual: true, by: interaction.user.id, summary: content.summary });
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Recommendation posted', description: `${content.summary} was posted in <#${channel.id}>.`, color: 'success' })] });
      }
    } catch (error) {
      logger.error(`[LUCA /movie] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Movie command failed', description: String(error.message).slice(0, 300), color: 'error' })] });
    }
  },
};

export { pickMovieRecommendation, formatRuntime, isTmdbConfigured };
