import { Platform } from '../../types/platform.ts';
import type { PlatformResult } from '../../types/platform.ts';
import type { TrackQuery } from '../../types/search.ts';
import { BaseProvider } from './BaseProvider.ts';
import {
  artistUrls,
  creditName,
  releasesOfRecording,
  searchRecordings,
  urlsOf,
} from '../musicbrainz/client.ts';

/** Minimum match between the query and a MusicBrainz recording to trust its links. */
const MIN_RECORDING_CONFIDENCE = 0.5;
/** An artist page proves the artist sells on Bandcamp, not that this track is there. */
const ARTIST_PAGE_CONFIDENCE = 0.45;

const isBandcampUrl = (u: string) => /^https?:\/\/([a-z0-9-]+\.)*bandcamp\.com\//i.test(u);

/**
 * Bandcamp Provider — finds Bandcamp pages through MusicBrainz URL relationships.
 *
 * Since ~October 2026 Bandcamp answers automated requests (search and
 * artist/album pages) with a JavaScript "Client Challenge", so the Worker can
 * no longer scrape it. MusicBrainz records the Bandcamp page of many releases
 * and artists, which gives real links without touching Bandcamp:
 *   1. the release(s) containing the matched recording → album/EP page
 *   2. otherwise the artist's Bandcamp page
 *   3. otherwise a manual Bandcamp search link
 */
export class BandcampProvider extends BaseProvider {
  platform = Platform.BANDCAMP;

  async search(query: TrackQuery): Promise<PlatformResult[]> {
    try {
      const results = await this.searchViaMusicBrainz(query);
      if (results.length > 0) return results;
    } catch {
      // MusicBrainz unreachable or throttled — fall through to the manual link.
    }
    return [this.manualSearch(query)];
  }

  private async searchViaMusicBrainz(query: TrackQuery): Promise<PlatformResult[]> {
    const recordings = (await searchRecordings(query.artist, query.title))
      .map((rec) => {
        const artist = creditName(rec['artist-credit']);
        return { rec, artist, confidence: this.computeConfidence(query, { title: rec.title, artist }) };
      })
      .filter((c) => c.confidence >= MIN_RECORDING_CONFIDENCE)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 3);

    // 1. Release pages
    for (const { rec, artist, confidence } of recordings) {
      const releases = await releasesOfRecording(rec);
      const results: PlatformResult[] = [];
      const seen = new Set<string>();
      for (const release of releases) {
        for (const url of urlsOf(release.relations).filter(isBandcampUrl)) {
          const key = url.replace(/\/+$/, '').toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          results.push({
            platform: Platform.BANDCAMP,
            url,
            title: rec.title,
            artist: `${artist} — ${release.title}`,
            artworkUrl: release['cover-art-archive']?.front
              ? `https://coverartarchive.org/release/${release.id}/front-250`
              : undefined,
            available: true,
            confidence,
            extras: { releaseDate: release.date },
          });
        }
      }
      if (results.length > 0) return results;
    }

    // 2. Artist page (of the best-matching recording's main artist)
    const best = recordings[0];
    const artistId = best?.rec['artist-credit']?.[0]?.artist.id;
    if (best && artistId) {
      const url = (await artistUrls(artistId)).find(isBandcampUrl);
      if (url) {
        return [{
          platform: Platform.BANDCAMP,
          url,
          title: 'Artist page',
          artist: best.rec['artist-credit']![0].name,
          available: true,
          confidence: ARTIST_PAGE_CONFIDENCE,
        }];
      }
    }

    return [];
  }

  private manualSearch(query: TrackQuery): PlatformResult {
    return {
      platform: Platform.BANDCAMP,
      url: `https://bandcamp.com/search?q=${encodeURIComponent(`${query.artist} ${query.title}`)}&item_type=t`,
      title: query.title,
      artist: query.artist,
      available: true,
      confidence: 0,
      manualSearch: true,
    };
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}
