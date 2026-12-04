import { useCallback } from 'react';
import { nanoid } from 'nanoid';
import { usePlaylistStore } from '../stores/playlistStore.ts';
import { TextParser } from '../services/import/TextParser.ts';
import { LinkResolver } from '../services/import/LinkResolver.ts';
import { SpotifyPlaylistFetcher } from '../services/import/SpotifyPlaylistFetcher.ts';
import { YouTubePlaylistFetcher } from '../services/import/YouTubePlaylistFetcher.ts';
import { SoundCloudSetFetcher } from '../services/import/SoundCloudSetFetcher.ts';
import { SearchOrchestrator } from '../services/search/SearchOrchestrator.ts';
import { ResultAggregator } from '../services/search/ResultAggregator.ts';
import { MusicBrainzProvider } from '../services/providers/MusicBrainzProvider.ts';
import { BandcampProvider } from '../services/providers/BandcampProvider.ts';
import { BeatportProvider } from '../services/providers/BeatportProvider.ts';
import { DiscogsProvider } from '../services/providers/DiscogsProvider.ts';
import { LocalStore } from '../services/storage/LocalStore.ts';
import type { Playlist, TrackResult } from '../types/track.ts';

// Singleton orchestrator with all available providers
// Bandcamp links come from MusicBrainz URL relationships (Bandcamp blocks scraping)
// Beatport generates manual search links (no Worker needed)
// MusicBrainz, Discogs use direct APIs (no Worker needed)
const orchestrator = new SearchOrchestrator([
  new MusicBrainzProvider(),
  new DiscogsProvider(),
  new BandcampProvider(),
  new BeatportProvider(),
]);

/**
 * Translates raw API errors into user-friendly messages.
 */
function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);

  // Spotify
  if (msg.includes('403')) return 'This playlist is private or inaccessible. Make sure it is set to public on Spotify.';
  if (msg.includes('404') && msg.toLowerCase().includes('spotify')) return 'Spotify playlist not found. Check the link and try again.';
  if (msg.includes('429')) return 'Too many requests. Please wait a minute and try again.';
  if (msg.includes('token') && msg.includes('400')) return 'Spotify authentication error. Please try again in a few minutes.';

  // Network
  if (msg.includes('Cannot reach worker') || msg.includes('Failed to fetch') || msg.includes('NetworkError'))
    return 'Service temporarily unavailable. Please check your connection and try again.';

  // YouTube
  if (msg.toLowerCase().includes('youtube') && msg.includes('403')) return 'YouTube API quota exceeded. Try again later or paste tracks manually.';

  // Fallback
  return msg;
}

/**
 * Retry wrapper — attempts fn once, retries once on failure with a short delay.
 */
async function withRetry<T>(fn: () => Promise<T>, delayMs = 1500): Promise<T> {
  try {
    return await fn();
  } catch (firstErr) {
    console.log('[Retry] First attempt failed, retrying in', delayMs, 'ms...', firstErr);
    await new Promise((r) => setTimeout(r, delayMs));
    return fn();
  }
}

/**
 * Hook that orchestrates the full import + search flow.
 */
export function useSearch() {
  const { setCurrentPlaylist, updateTrackResult, setSearchStatus, setError } = usePlaylistStore();

  const importAndSearch = useCallback(
    async (rawInput: string) => {
      setSearchStatus('parsing');
      setError(null);

      try {
        const inputType = LinkResolver.detect(rawInput);

        let tracks: TrackResult[];
        let source: Playlist['source'] = 'text';

        if (inputType.type === 'text') {
          const parsed = TextParser.parse(rawInput);
          if (parsed.length === 0) {
            setError('Could not parse any tracks. Use format: Artist - Title');
            setSearchStatus('idle');
            return;
          }
          tracks = parsed.map((input) => ({
            input,
            results: [],
            searchedAt: new Date().toISOString(),
            status: 'pending' as const,
          }));
        } else if (inputType.type === 'spotify_track') {
          const parsed = await withRetry(() => SpotifyPlaylistFetcher.fetchTrack(inputType.id));
          if (parsed.length === 0) {
            setError('Spotify track not found.');
            setSearchStatus('idle');
            return;
          }
          tracks = parsed.map((input) => ({
            input,
            results: [],
            searchedAt: new Date().toISOString(),
            status: 'pending' as const,
          }));
          source = 'spotify_link';
        } else if (inputType.type === 'spotify_album') {
          const parsed = await withRetry(() => SpotifyPlaylistFetcher.fetchAlbum(inputType.id));
          if (parsed.length === 0) {
            setError('No tracks found in Spotify album.');
            setSearchStatus('idle');
            return;
          }
          tracks = parsed.map((input) => ({
            input,
            results: [],
            searchedAt: new Date().toISOString(),
            status: 'pending' as const,
          }));
          source = 'spotify_link';
        } else if (inputType.type === 'spotify_playlist') {
          const parsed = await withRetry(() => SpotifyPlaylistFetcher.fetch(inputType.id));
          if (parsed.length === 0) {
            setError('No tracks found in Spotify playlist.');
            setSearchStatus('idle');
            return;
          }
          tracks = parsed.map((input) => ({
            input,
            results: [],
            searchedAt: new Date().toISOString(),
            status: 'pending' as const,
          }));
          source = 'spotify_link';
        } else if (inputType.type === 'youtube_playlist') {
          const { tracks: parsed, skipped } = await withRetry(() => YouTubePlaylistFetcher.fetch(inputType.id));
          if (parsed.length === 0) {
            const hint = skipped.length > 0
              ? ` ${skipped.length} titles could not be parsed (no "Artist - Title" format).`
              : '';
            setError(`No tracks found in YouTube playlist.${hint}`);
            setSearchStatus('idle');
            return;
          }
          tracks = parsed.map((input) => ({
            input,
            results: [],
            searchedAt: new Date().toISOString(),
            status: 'pending' as const,
          }));
          source = 'youtube_link';
        } else if (inputType.type === 'soundcloud_set') {
          const parsed = await withRetry(() => SoundCloudSetFetcher.fetch(inputType.url));
          if (parsed.length === 0) {
            setError('No tracks found in SoundCloud set.');
            setSearchStatus('idle');
            return;
          }
          tracks = parsed.map((input) => ({
            input,
            results: [],
            searchedAt: new Date().toISOString(),
            status: 'pending' as const,
          }));
          source = 'soundcloud_link';
        } else {
          setError(`Import not yet supported for: ${inputType.type}. Paste tracks as text.`);
          setSearchStatus('idle');
          return;
        }

        const playlist: Playlist = {
          id: nanoid(),
          name: `Import ${new Date().toLocaleDateString()}`,
          source,
          tracks,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        setCurrentPlaylist(playlist);
        setSearchStatus('searching');

        // Save to search history
        LocalStore.addToHistory({
          id: playlist.id,
          name: playlist.name,
          source,
          rawInput: rawInput,
          trackCount: tracks.length,
          searchedAt: new Date().toISOString(),
        });

        // Search tracks in parallel batches of CONCURRENCY
        const CONCURRENCY = 3;
        for (let i = 0; i < tracks.length; i += CONCURRENCY) {
          const batch = tracks.slice(i, i + CONCURRENCY);

          // Mark batch as searching
          for (const track of batch) {
            updateTrackResult(track.input.id, { status: 'searching' });
          }

          // Run batch in parallel
          await Promise.allSettled(
            batch.map(async (track) => {
              try {
                const results = await orchestrator.searchTrack({
                  title: track.input.title,
                  artist: track.input.artist,
                  label: track.input.label,
                  album: track.input.album,
                  isrc: track.input.isrc,
                });

                const filtered = ResultAggregator.filterByConfidence(results, 0.3);
                const sorted = ResultAggregator.sortByConfidence(filtered);
                const bestMatch = ResultAggregator.getBestMatch(sorted);

                updateTrackResult(track.input.id, {
                  results: sorted,
                  bestMatch,
                  status: 'done',
                  searchedAt: new Date().toISOString(),
                });
              } catch {
                updateTrackResult(track.input.id, { status: 'error' });
              }
            }),
          );
        }

        setSearchStatus('done');
      } catch (err) {
        const message = friendlyError(err);
        setError(message);
        setSearchStatus('error');
      }
    },
    [setCurrentPlaylist, updateTrackResult, setSearchStatus, setError],
  );

  return { importAndSearch };
}
