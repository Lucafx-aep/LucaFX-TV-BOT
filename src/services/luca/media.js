// Movie data (TMDb when TMDB_API_KEY is configured) and community content pools.
// Facts such as ratings and release dates are only shown when they come from TMDb.

import { createEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMAGE = 'https://image.tmdb.org/t/p/w780';

export const FALLBACK_MOVIES = [
  { title: 'The Shawshank Redemption', year: 1994, genres: ['Drama'], overview: 'Two imprisoned men bond over years and find hope and friendship inside a prison.' },
  { title: 'The Dark Knight', year: 2008, genres: ['Action', 'Crime', 'Drama'], overview: 'Batman faces a chaotic criminal who pushes Gotham and its heroes to their limits.' },
  { title: 'Inception', year: 2010, genres: ['Action', 'Sci-Fi', 'Thriller'], overview: 'A thief who enters dreams to steal secrets is offered a chance at redemption.' },
  { title: 'Interstellar', year: 2014, genres: ['Adventure', 'Drama', 'Sci-Fi'], overview: 'A team of explorers travels through a wormhole in search of a new home for humanity.' },
  { title: 'The Matrix', year: 1999, genres: ['Action', 'Sci-Fi'], overview: 'A hacker discovers the world he knows is a simulation and joins a rebellion against it.' },
  { title: 'Spirited Away', year: 2001, genres: ['Animation', 'Family', 'Fantasy'], overview: 'A young girl enters a world of spirits and must work to free her parents.' },
  { title: 'Parasite', year: 2019, genres: ['Comedy', 'Drama', 'Thriller'], overview: 'A poor family slowly becomes entangled with a wealthy household.' },
  { title: 'The Godfather', year: 1972, genres: ['Crime', 'Drama'], overview: 'The aging head of a crime family passes control to his reluctant son.' },
  { title: 'Pulp Fiction', year: 1994, genres: ['Crime', 'Drama'], overview: 'Interlocking stories of hitmen, a boxer and a gangster unfold out of order.' },
  { title: 'Forrest Gump', year: 1994, genres: ['Drama', 'Romance'], overview: 'A kind man with a simple outlook lives through decades of American history.' },
  { title: 'Gladiator', year: 2000, genres: ['Action', 'Adventure', 'Drama'], overview: 'A betrayed Roman general rises as a gladiator to face the man who ruined his life.' },
  { title: 'The Lion King', year: 1994, genres: ['Animation', 'Family', 'Drama'], overview: 'A young lion prince flees his kingdom and must find the courage to return.' },
  { title: 'Back to the Future', year: 1985, genres: ['Adventure', 'Comedy', 'Sci-Fi'], overview: 'A teenager is sent back in time and must make sure his parents fall in love.' },
  { title: 'Jurassic Park', year: 1993, genres: ['Adventure', 'Sci-Fi', 'Thriller'], overview: 'A preview tour of a dinosaur theme park goes wrong.' },
  { title: 'The Prestige', year: 2006, genres: ['Drama', 'Mystery', 'Thriller'], overview: 'Two rival stage magicians push their obsession to dangerous extremes.' },
  { title: 'Whiplash', year: 2014, genres: ['Drama', 'Music'], overview: 'A young drummer clashes with a demanding music teacher at an elite school.' },
  { title: 'Mad Max: Fury Road', year: 2015, genres: ['Action', 'Adventure', 'Sci-Fi'], overview: 'A woman rebels against a tyrannical ruler in a high-speed chase across a wasteland.' },
  { title: 'Coco', year: 2017, genres: ['Animation', 'Family', 'Fantasy'], overview: 'A boy travels to the land of the dead to uncover his familys musical history.' },
  { title: 'Dune', year: 2021, genres: ['Adventure', 'Sci-Fi', 'Drama'], overview: 'A young noble travels to a desert planet and is drawn into a struggle for its future.' },
  { title: 'Everything Everywhere All at Once', year: 2022, genres: ['Action', 'Adventure', 'Sci-Fi'], overview: 'A woman discovers she must connect with parallel versions of herself to save reality.' },
  { title: 'Spider-Man: Into the Spider-Verse', year: 2018, genres: ['Animation', 'Action', 'Adventure'], overview: 'A teenager from Brooklyn becomes Spider-Man and meets heroes from other dimensions.' },
  { title: 'The Grand Budapest Hotel', year: 2014, genres: ['Adventure', 'Comedy', 'Crime'], overview: 'A legendary concierge and his lobby boy get caught up in a hotel inheritance mystery.' },
  { title: 'Arrival', year: 2016, genres: ['Drama', 'Sci-Fi', 'Mystery'], overview: 'A linguist works to understand the language of visitors from beyond Earth.' },
  { title: 'Oppenheimer', year: 2023, genres: ['Drama', 'History'], overview: 'The story of the scientist who led the race to build the atomic bomb.' },
];

export const DISCUSSION_PROMPTS = [
  'What movie had a twist that you did not see coming? Use spoiler tags!',
  'Name one film you can rewatch anytime. What makes it work?',
  'Which movie has the best soundtrack? Drop a song from it.',
  'What is a sequel that was better than the original?',
  'Which movie villain do you love to hate, and why?',
  'What movie do you think is underrated and needs more attention?',
  'Best opening scene in movie history: go!',
  'Which animated film surprised you the most as an adult?',
  'What is a movie you walked into with no expectations and loved?',
  'Which director has the most consistent filmography for you?',
  'What is the scariest movie you have ever seen?',
  'Pick one movie from the 90s that still holds up today.',
  'What movie made you cry, even if you did not expect it?',
  'Which movie world would you want to live in for one week?',
  'What is your favorite movie quote of all time?',
  'Which TV series had the strongest first season?',
  'Sub or dub? Defend your answer with an example.',
  'What is a movie remake that actually worked?',
  'Which fictional character deserves their own spin-off?',
  'What is the best movie snack combo for a watch party?',
  'Which film genre do you want to watch more of this month?',
  'What is a movie trailer that got you excited instantly?',
  'What movie do you wish you could watch again for the first time?',
  'Best on-screen duo in a film: who is it?',
];

export const CONVERSATION_PROMPTS = [
  'What is something small that made your day better this week?',
  'What are you watching, playing or listening to right now?',
  'Drop a song that always improves your mood.',
  'What is one hobby you want to try this year?',
  'Coffee, tea or something else? What is your go-to order?',
  'What show are you binge-watching right now? Worth starting?',
  'What is your favorite way to relax after a long day?',
  'If you could travel anywhere next month, where would you go?',
  'What is a game you keep coming back to?',
  'Share one good thing that happened today.',
  'What is your favorite comfort food?',
  'What is a skill you would love to learn?',
  'Which upcoming release are you most excited about?',
  'What is the best advice you have heard recently?',
  'Sunrise or sunset? Pick one and say why.',
  'What is one app or tool you could not live without?',
];

export const INTRO_PROMPTS = [
  'New here? Tell us your name, favorite movie or game, and what you want to see in the community.',
  'Welcome to LUCA FX! Share a quick hello: what brought you here?',
  'Say hi to the community. What do you enjoy talking about most?',
  'New member check-in: name, favorite genre, and one fun fact.',
  'Introduce yourself. What should people tag you for?',
];

export const CREATIVE_PROMPTS = [
  'Share something you made this week. Art, edit, cosplay, music or writing are all welcome.',
  'Pick a scene from your favorite film and imagine it as fan art. What would it look like?',
  'What is your current creative project? Show us a work-in-progress.',
  'What inspires your style? Share a reference that you love.',
  'Share a short piece of writing or a line you are proud of.',
  'What tools do you use? Give tips to newer creatives.',
  'Drop your favorite custom emote idea for the server.',
];

export const GAMING_PROMPTS = [
  'What game are you playing this week? Looking for a squad?',
  'Which game has the best co-op experience?',
  'Post your current main game and what roles you enjoy.',
  'Best gaming moment you had with friends: tell the story.',
  'What is a game you think everyone should try at least once?',
  'Which gaming soundtrack lives in your head rent free?',
  'Looking for a group? Share the game, platform and time you play.',
];

export const TECH_TIPS = [
  'Tip: enable two-factor authentication on your main accounts, especially email and Discord.',
  'Tip: use a password manager so each account has a unique password.',
  'Tip: before sharing a screenshot, check that no personal or private info is visible.',
  'Tip: keep one backup of important files in a second location.',
  'Question: what is one tool or shortcut that saves you time every day?',
  'Tip: update your devices when security updates arrive. It takes minutes and closes known gaps.',
  'Tip: when reporting a bug, add what you did, what you expected, and what happened.',
  'Tip: use strong passphrases instead of short passwords with symbols.',
];

export const RULES_TIPS = [
  'Friendly reminder: keep discussions respectful and use spoiler tags for story details.',
  'Friendly reminder: share links in the right channels and avoid invite spam.',
  'Friendly reminder: keep self-promotion in the channels made for it and ask staff before big posts.',
  'Friendly reminder: report problems with /report or /ticket instead of arguing in chat.',
];

export const POLL_TEMPLATES = [
  { id: 'movie-night-genre', question: 'Which genre should we pick for the next movie night?', options: ['Action', 'Comedy', 'Sci-Fi', 'Animation', 'Horror'] },
  { id: 'best-era', question: 'Which movie era do you enjoy most?', options: ['80s', '90s', '2000s', '2010s', '2020s'] },
  { id: 'watch-party-day', question: 'Which day works best for the next watch party?', options: ['Friday', 'Saturday', 'Sunday', 'Weekday evening'] },
  { id: 'game-night', question: 'What should we play at the next game night?', options: ['FPS', 'RPG', 'Party game', 'Retro game', 'Strategy'] },
  { id: 'community-content', question: 'What content do you want more of on the server?', options: ['Movie nights', 'Gaming events', 'Art contests', 'Tech talks', 'Music sessions'] },
  { id: 'poll-length', question: 'How long should our watch parties last?', options: ['One movie', 'Double feature', 'Movie plus chat', 'Short session under 1 hour'] },
  { id: 'movie-source', question: 'What should the next poll-of-the-week be about?', options: ['Movies', 'TV shows', 'Gaming', 'Technology', 'Community'] },
  { id: 'lucafx-apps', question: 'Which LUCA FX app area should we improve first?', options: ['Media discovery', 'Streaming tools', 'Community features', 'Website', 'Something new'] },
];

export function isTmdbConfigured() {
  return Boolean((process.env.TMDB_API_KEY || '').trim());
}

export async function tmdbFetch(path, params = {}) {
  const apiKey = (process.env.TMDB_API_KEY || '').trim();
  if (!apiKey) throw new Error('TMDB_API_KEY is not configured.');

  const url = new URL(`${TMDB_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }

  const headers = { Accept: 'application/json' };
  // v4 Read Access Tokens are long JWTs; v3 API keys are short hex strings.
  if (apiKey.length > 40) headers.Authorization = `Bearer ${apiKey}`;
  else url.searchParams.set('api_key', apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`TMDb request failed (${response.status}): ${text.slice(0, 120)}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeTmdbMovie(details, extra = {}) {
  const genres = Array.isArray(details.genres)
    ? details.genres.map((g) => g.name)
    : Array.isArray(details.genre_ids)
      ? []
      : [];
  return {
    id: details.id,
    title: details.title || details.original_title || 'Untitled',
    year: details.release_date ? details.release_date.slice(0, 4) : null,
    releaseDate: details.release_date || null,
    genres,
    rating: typeof details.vote_average === 'number' && details.vote_average > 0 ? Math.round(details.vote_average * 10) / 10 : null,
    votes: details.vote_count ?? null,
    runtime: details.runtime ?? null,
    overview: details.overview || null,
    posterUrl: details.poster_path ? `${TMDB_IMAGE}${details.poster_path}` : null,
    backdropUrl: details.backdrop_path ? `${TMDB_IMAGE}${details.backdrop_path}` : null,
    tmdbUrl: details.id ? `https://www.themoviedb.org/movie/${details.id}` : null,
    trailerUrl: extra.trailerUrl || null,
    trailerName: extra.trailerName || null,
    source: 'tmdb',
  };
}

export function extractTrailer(videos) {
  const results = Array.isArray(videos?.results) ? videos.results : [];
  const youtube = results.filter((v) => (v.site || '').toLowerCase() === 'youtube' && v.key);
  const official = youtube.find((v) => (v.type || '').toLowerCase() === 'trailer' && v.official) || youtube.find((v) => (v.type || '').toLowerCase() === 'trailer') || youtube.find((v) => (v.type || '').toLowerCase() === 'teaser') || youtube[0];
  if (!official) return null;
  return {
    trailerUrl: `https://www.youtube.com/watch?v=${official.key}`,
    trailerName: official.name || 'Official trailer',
  };
}

export async function getTmdbMovieDetails(id) {
  const details = await tmdbFetch(`/movie/${id}`, { append_to_response: 'videos' });
  return normalizeTmdbMovie(details, extractTrailer(details.videos) || {});
}

export async function searchTmdbMovies(query) {
  const data = await tmdbFetch('/search/movie', { query, include_adult: false, language: 'en-US', page: 1 });
  const results = Array.isArray(data.results) ? data.results.slice(0, 5) : [];
  return results.map((item) => normalizeTmdbMovie(item));
}

/**
 * Pick a movie for the daily recommendation, avoiding already posted TMDb IDs/titles.
 */
export async function pickMovieRecommendation(excludeIds = [], excludeTitles = []) {
  const excludedIds = new Set(excludeIds.map(String));
  const excludedTitles = new Set(excludeTitles.map((t) => String(t).toLowerCase()));

  if (isTmdbConfigured()) {
    try {
      const lists = ['/movie/popular', '/movie/top_rated', '/movie/now_playing'];
      const listPath = lists[Math.floor(Math.random() * lists.length)];
      const page = 1 + Math.floor(Math.random() * 3);
      const data = await tmdbFetch(listPath, { language: 'en-US', page });
      const candidates = (data.results || []).filter((item) => item && item.id && !excludedIds.has(String(item.id)));
      if (candidates.length > 0) {
        const choice = candidates[Math.floor(Math.random() * candidates.length)];
        const details = await getTmdbMovieDetails(choice.id);
        if (!details.overview) details.overview = 'No synopsis is available from TMDb for this movie yet.';
        return details;
      }
    } catch (error) {
      logger.warn(`[LUCA] TMDb recommendation lookup failed: ${error.message}`);
    }
  }

  const pool = FALLBACK_MOVIES.filter((m) => !excludedTitles.has(m.title.toLowerCase()) && !excludeIds.includes(m.title));
  const pick = (pool.length > 0 ? pool : FALLBACK_MOVIES)[Math.floor(Math.random() * (pool.length || FALLBACK_MOVIES.length))];
  return { ...pick, id: null, rating: null, votes: null, runtime: null, releaseDate: null, posterUrl: null, tmdbUrl: null, source: 'curated' };
}

export async function pickTrailerDrop(excludeIds = []) {
  if (!isTmdbConfigured()) return null;
  try {
    const data = await tmdbFetch('/movie/upcoming', { language: 'en-US', page: 1 });
    const excluded = new Set(excludeIds.map(String));
    const candidates = (data.results || []).filter((item) => item?.id && !excluded.has(String(item.id))).slice(0, 12);
    for (const candidate of candidates) {
      try {
        const details = await getTmdbMovieDetails(candidate.id);
        if (details.trailerUrl && details.overview) return details;
      } catch {
        // try next candidate
      }
    }
  } catch (error) {
    logger.warn(`[LUCA] TMDb trailer lookup failed: ${error.message}`);
  }
  return null;
}

export function pickFromPool(pool, usedKeys = [], keyFn = (item) => JSON.stringify(item)) {
  const used = new Set(usedKeys);
  const fresh = pool.filter((item) => !used.has(keyFn(item)));
  const source = fresh.length > 0 ? fresh : pool;
  const item = source[Math.floor(Math.random() * source.length)];
  return { item, key: keyFn(item), reused: fresh.length === 0 };
}

export function formatRuntime(minutes) {
  if (!minutes || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

export function buildMovieEmbed(movie, { title = 'Daily Movie Recommendation', discussion = null, footerNote = null } = {}) {
  const fields = [];
  if (movie.year) fields.push({ name: 'Year', value: String(movie.year), inline: true });
  if (Array.isArray(movie.genres) && movie.genres.length > 0) fields.push({ name: 'Genres', value: movie.genres.join(', '), inline: true });
  if (movie.rating) fields.push({ name: 'TMDb Rating', value: `${movie.rating}/10${movie.votes ? ` (${movie.votes} votes)` : ''}`, inline: true });
  const runtime = formatRuntime(movie.runtime);
  if (runtime) fields.push({ name: 'Runtime', value: runtime, inline: true });
  if (movie.releaseDate) fields.push({ name: 'Release Date', value: movie.releaseDate, inline: true });
  if (movie.overview) fields.push({ name: 'Synopsis', value: String(movie.overview).slice(0, 1000), inline: false });
  if (discussion) fields.push({ name: 'Discussion Question', value: discussion, inline: false });
  if (footerNote) fields.push({ name: 'Source', value: footerNote, inline: false });

  return createEmbed({
    title: `${title}: ${movie.title}${movie.year ? ` (${movie.year})` : ''}`,
    description: movie.source === 'tmdb'
      ? `Data from TMDb. ${movie.tmdbUrl ? `[View on TMDb](${movie.tmdbUrl})` : ''}`
      : 'Curated pick. Add TMDB_API_KEY for live ratings, posters and release dates.',
    color: 'primary',
    fields,
    image: movie.posterUrl || null,
    url: movie.tmdbUrl || null,
  });
}

export function buildTrailerEmbed(movie) {
  const fields = [];
  if (movie.releaseDate) fields.push({ name: 'Release Date', value: movie.releaseDate, inline: true });
  if (Array.isArray(movie.genres) && movie.genres.length > 0) fields.push({ name: 'Genres', value: movie.genres.join(', '), inline: true });
  if (movie.overview) fields.push({ name: 'About', value: String(movie.overview).slice(0, 900), inline: false });
  if (movie.trailerUrl) fields.push({ name: 'Official Trailer', value: movie.trailerUrl, inline: false });

  return createEmbed({
    title: `Trailer Drop: ${movie.title}${movie.year ? ` (${movie.year})` : ''}`,
    description: movie.trailerName ? `New trailer: **${movie.trailerName}**` : 'A new trailer just dropped.',
    color: 'secondary',
    fields,
    thumbnail: movie.posterUrl || null,
    url: movie.trailerUrl || movie.tmdbUrl || null,
  });
}
