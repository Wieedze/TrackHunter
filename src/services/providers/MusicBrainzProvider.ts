import { Platform } from '../../types/platform.ts';
import type { PlatformResult } from '../../types/platform.ts';
import type { TrackQuery } from '../../types/search.ts';
import { BaseProvider } from './BaseProvider.ts';
import { searchRecordings } from '../musicbrainz/client.ts';

/**
 * MusicBrainz Provider — Free API, CORS OK.
 * Rate limit: 1 req/sec.
 */
export class MusicBrainzProvider extends BaseProvider {
  platform = Platform.MUSICBRAINZ;

  async search(query: TrackQuery): Promise<PlatformResult[]> {
    // Shared with BandcampProvider: one rate-limited, cached search per track.
    const recordings = (await searchRecordings(query.artist, query.title)).slice(0, 5);

    return recordings.map((rec) => {
      const artist = rec['artist-credit']?.[0]?.name ?? '';
      const release = rec.releases?.[0];
      return {
        platform: Platform.MUSICBRAINZ,
        externalId: rec.id,
        url: `https://musicbrainz.org/recording/${rec.id}`,
        title: rec.title,
        artist,
        available: true,
        confidence: this.computeConfidence(query, { title: rec.title, artist }),
        extras: {
          releaseDate: release?.date,
        },
      } satisfies PlatformResult;
    });
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}
