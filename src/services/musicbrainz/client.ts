/**
 * Shared MusicBrainz client.
 *
 * MusicBrainz allows ~1 request/second per client, so every MusicBrainz call
 * in the app goes through one serial queue. Responses are memoised for the
 * session, so the MusicBrainz and Bandcamp providers share one recording
 * search per track and tracks from the same release share one release lookup.
 */

const BASE_URL = 'https://musicbrainz.org/ws/2';
const MIN_INTERVAL_MS = 1100;

export interface MBArtistCredit {
  name: string;
  joinphrase?: string;
  artist: { id: string; name: string };
}

export interface MBRecording {
  id: string;
  title: string;
  score: number;
  'artist-credit'?: MBArtistCredit[];
  releases?: Array<{
    id: string;
    title: string;
    date?: string;
    'label-info'?: Array<{ label?: { name: string } }>;
  }>;
  isrcs?: string[];
}

interface MBUrlRelation {
  url?: { resource: string };
}

export interface MBRelease {
  id: string;
  title: string;
  date?: string;
  relations?: MBUrlRelation[];
  'cover-art-archive'?: { front?: boolean };
}

let queue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

/** Serialised, rate-limited GET; retries 503 (MusicBrainz throttling) with growing back-off. */
function mbFetch<T>(path: string): Promise<T> {
  const run = async (): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastRequestAt + MIN_INTERVAL_MS * (attempt + 1) - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastRequestAt = Date.now();

      const res = await fetch(`${BASE_URL}${path}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 503 && attempt < 3) continue; // throttled: back off and retry
      if (!res.ok) throw new Error(`MusicBrainz ${res.status}`);
      return (await res.json()) as T;
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

const cache = new Map<string, Promise<unknown>>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  let hit = cache.get(key) as Promise<T> | undefined;
  if (!hit) {
    hit = load();
    cache.set(key, hit);
    hit.catch(() => cache.delete(key)); // don't memoise failures
  }
  return hit;
}

/** First credited artist: "A, B" (Spotify) → "A". Searching on it is more robust than the full credit. */
export function primaryArtist(artist: string): string {
  return artist.split(/,|&| feat\.? | ft\.? | x | vs\.? /i)[0].trim() || artist;
}

/** "Track - X Remix" → "Track": the phrase query then matches "Track (X remix)" too. */
export function baseTitle(title: string): string {
  return title.split(' - ')[0].replace(/\s*[([].*?[)\]]\s*/g, ' ').trim() || title;
}

const escapeLucene = (s: string) => s.replace(/["\\]/g, '\\$&');

export function searchRecordings(artist: string, title: string): Promise<MBRecording[]> {
  const a = primaryArtist(artist);
  const t = baseTitle(title);
  const query = `recording:"${escapeLucene(t)}" AND artist:"${escapeLucene(a)}"`;
  return cached(`rec|${a.toLowerCase()}|${t.toLowerCase()}`, async () => {
    const data = await mbFetch<{ recordings?: MBRecording[] }>(
      `/recording?query=${encodeURIComponent(query)}&limit=10&fmt=json`,
    );
    return data.recordings ?? [];
  });
}

/**
 * Releases containing the recording, with their URL relationships.
 * One browse request when it works; MusicBrainz answers 500 to it for some
 * recordings, so fall back to looking up the releases listed in the search hit.
 */
export function releasesOfRecording(recording: MBRecording): Promise<MBRelease[]> {
  return cached(`rels|${recording.id}`, async () => {
    try {
      const data = await mbFetch<{ releases?: MBRelease[] }>(
        `/release?recording=${recording.id}&inc=url-rels&limit=50&fmt=json`,
      );
      return data.releases ?? [];
    } catch {
      const ids = (recording.releases ?? []).slice(0, 3).map((r) => r.id);
      const settled = await Promise.allSettled(ids.map(lookupRelease));
      return settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
    }
  });
}

function lookupRelease(releaseId: string): Promise<MBRelease> {
  return cached(`release|${releaseId}`, () => mbFetch<MBRelease>(`/release/${releaseId}?inc=url-rels&fmt=json`));
}

export function artistUrls(artistId: string): Promise<string[]> {
  return cached(`artist|${artistId}`, async () => {
    const data = await mbFetch<{ relations?: MBUrlRelation[] }>(`/artist/${artistId}?inc=url-rels&fmt=json`);
    return urlsOf(data.relations);
  });
}

export function urlsOf(relations: MBUrlRelation[] | undefined): string[] {
  return (relations ?? []).map((r) => r.url?.resource).filter((u): u is string => !!u);
}

export function creditName(credits: MBArtistCredit[] | undefined): string {
  return (credits ?? []).map((c) => c.name + (c.joinphrase ?? '')).join('').trim();
}
