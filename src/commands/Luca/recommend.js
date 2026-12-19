import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getLucaConfig } from '../../services/luca/store.js';
import { isGeminiConfigured, geminiGenerate } from '../../services/luca/gemini.js';
import {
  isTmdbConfigured, tmdbFetch, getTmdbMovieDetails, buildMovieEmbed, pickMovieRecommendation, FALLBACK_MOVIES,
} from '../../services/luca/media.js';
import { DISCUSSION_PROMPTS } from '../../services/luca/media.js';

const GENRES = {
  action: 28, adventure: 12, animation: 16, comedy: 35, crime: 80, documentary: 99, drama: 18,
  family: 10751, fantasy: 14, history: 36, horror: 27, music: 10402, mystery: 9648, romance: 10749,
  'sci-fi': 878, scifi: 878, thriller: 53, war: 10752, western: 37,
};

export default {
  data: new SlashCommandBuilder()
    .setName('recommend')
    .setDescription('Get a movie recommendation, optionally by genre or mood')
    .addStringOption((o) => o.setName('genre').setDescription('Optional genre, example sci-fi, comedy, animation'))
    .addStringOption((o) => o.setName('mood').setDescription('Optional mood or request, example "something relaxing"')),

  category: 'Luca',

  async execute(interaction, config, client) {
    const deferred = await InteractionHelper.safeDefer(interaction);
    if (!deferred) return;
    const guild = interaction.guild;
    const genre = (interaction.options.getString('genre') || '').trim().toLowerCase();
    const mood = (interaction.options.getString('mood') || '').trim();

    try {
      const lucaConfig = await getLucaConfig(client, guild.id);
      let movie = null;

      if (genre && isTmdbConfigured() && GENRES[genre]) {
        const page = 1 + Math.floor(Math.random() * 2);
        const data = await tmdbFetch('/discover/movie', { with_genres: GENRES[genre], sort_by: 'popularity.desc', page, 'vote_count.gte': 200, include_adult: false, language: 'en-US' });
        const candidates = Array.isArray(data.results) ? data.results : [];
        if (candidates.length > 0) {
          const pick = candidates[Math.floor(Math.random() * Math.min(candidates.length, 10))];
          movie = await getTmdbMovieDetails(pick.id);
        }
      }

      if (!movie && genre) {
        const fallback = FALLBACK_MOVIES.filter((m) => m.genres.some((g) => g.toLowerCase() === genre || g.toLowerCase().includes(genre)));
        if (fallback.length > 0) {
          const pick = fallback[Math.floor(Math.random() * fallback.length)];
          movie = { ...pick, id: null, rating: null, votes: null, runtime: null, releaseDate: null, posterUrl: null, tmdbUrl: null, source: 'curated' };
        }
      }

      if (!movie) movie = await pickMovieRecommendation();
      if (!movie) {
        return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'No recommendation', description: 'Could not pick a movie right now.', color: 'error' })] });
      }

      let discussion = DISCUSSION_PROMPTS[Math.floor(Math.random() * DISCUSSION_PROMPTS.length)];
      const notes = [];
      if (mood && isGeminiConfigured() && lucaConfig.ai?.enabled) {
        try {
          const { text } = await geminiGenerate({
            lucaConfig,
            systemPrompt: 'You explain in one or two short sentences why a movie fits a viewer request. Use only the given movie facts. Do not invent ratings or awards.',
            prompt: `Movie: ${movie.title} (${movie.year || 'year unknown'}). Genres: ${(movie.genres || []).join(', ') || 'unknown'}. Synopsis: ${movie.overview || 'none'}.\nViewer mood/request: ${mood.slice(0, 200)}\nExplain briefly why it fits.`,
            maxOutputTokens: 120,
          });
          if (text) notes.push(`Why this fits your mood: ${text.trim().replace(/@(everyone|here)/gi, '@\u200b$1')}`);
        } catch (error) {
          logger.debug(`[LUCA /recommend] AI mood note skipped: ${error.message}`);
        }
      }

      if (mood) discussion = discussion;
      const embed = buildMovieEmbed(movie, {
        title: 'Recommendation',
        discussion,
        footerNote: movie.source === 'tmdb' ? 'Data from TMDb' : 'Curated list (add TMDB_API_KEY for live ratings)',
      });
      for (const note of notes) embed.addFields({ name: 'Personal note', value: note.slice(0, 1024) });
      embed.addFields({ name: 'Requested by', value: `<@${interaction.user.id}>`, inline: true });

      const components = movie.tmdbUrl ? [{ type: 1, components: [{ type: 2, style: 5, label: 'View on TMDb', url: movie.tmdbUrl }] }] : [];
      return InteractionHelper.safeEditReply(interaction, { embeds: [embed], components });
    } catch (error) {
      logger.error(`[LUCA /recommend] ${error.message}`);
      return InteractionHelper.safeEditReply(interaction, { embeds: [createEmbed({ title: 'Recommendation failed', description: 'Could not build a recommendation right now. Please try again.', color: 'error' })] });
    }
  },
};
