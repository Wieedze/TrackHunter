/**
 * BPM + key for a track, from ReccoBeats (free, keyless, CORS-enabled).
 *
 * ReccoBeats is keyed by Spotify track ID. Spotify imports carry the ID; other
 * tracks get one from the Worker's Spotify search, which only returns an ID
 * when both title and artist match. Lookups made in the same tick are batched
 * into one ReccoBeats request (up to 40 IDs).
 *
 * GetSongBPM, the previous source, blocks automated clients since late 2026.
 */

const WORKER_URL = import.meta.env.VITE_WORKER_URL ?? 'http://localhost:8787';
const RECCOBEATS_URL = 'https://api.reccobeats.com/v1/audio-features';
const BATCH_SIZE = 40;

export interface AudioFeatures {
  bpm: number;
  /** e.g. "F#m", "Eb" */
  key: string;
  /** Camelot wheel notation, e.g. "11A" */
  camelot: string;
}

interface TrackRef {
  artist: string;
  title: string;
  spotifyId?: string;
}

const MAJOR = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR = ['Cm', 'C#m', 'Dm', 'D#m', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];

/** Pitch class (0 = C) + mode (1 = major) → key name and Camelot code. */
export function describeKey(pitchClass: number, mode: number): { key: string; camelot: string } | null {
  if (!Number.isInteger(pitchClass) || pitchClass < 0 || pitchClass > 11) return null;
  const major = mode === 1;
  // Camelot numbers follow the circle of fifths, C major = 8B; a minor key sits with its relative major.
  const majorPc = major ? pitchClass : (pitchClass + 3) % 12;
  const number = ((7 + ((majorPc * 7) % 12)) % 12) + 1;
  return {
    key: major ? MAJOR[pitchClass] : MINOR[pitchClass],
    camelot: `${number}${major ? 'B' : 'A'}`,
  };
}

// ── Spotify ID resolution ────────────────────────────────────────────────

const idCache = new Map<string, Promise<string | null>>();

function resolveSpotifyId(artist: string, title: string): Promise<string | null> {
  const cacheKey = `${artist}|${title}`.toLowerCase();
  let hit = idCache.get(cacheKey);
  if (!hit) {
    hit = fetch(
      `${WORKER_URL}/api/spotify/search?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`,
      { signal: AbortSignal.timeout(10000) },
    )
      .then(async (res) => (res.ok ? ((await res.json()) as { id?: string }).id ?? null : null))
      .catch(() => null);
    idCache.set(cacheKey, hit);
  }
  return hit;
}

// ── Batched ReccoBeats lookups ───────────────────────────────────────────

const featureCache = new Map<string, Promise<AudioFeatures | null>>();
let pending = new Map<string, (f: AudioFeatures | null) => void>();
let flushScheduled = false;

function scheduleFlush() {
  if (flushScheduled) return;
  flushScheduled = true;
  setTimeout(() => {
    flushScheduled = false;
    const batch = pending;
    pending = new Map();
    const ids = [...batch.keys()];
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      void fetchBatch(ids.slice(i, i + BATCH_SIZE), batch);
    }
  }, 50);
}

async function fetchBatch(ids: string[], resolvers: Map<string, (f: AudioFeatures | null) => void>) {
  const found = new Map<string, AudioFeatures>();
  try {
    const res = await fetch(`${RECCOBEATS_URL}?ids=${ids.join(',')}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        content?: Array<{ href?: string; tempo?: number; key?: number; mode?: number }>;
      };
      for (const item of data.content ?? []) {
        const id = item.href?.match(/track\/([A-Za-z0-9]+)/)?.[1];
        const key = describeKey(item.key ?? -1, item.mode ?? -1);
        const bpm = Math.round(item.tempo ?? 0);
        if (id && key && bpm > 0) found.set(id, { bpm, ...key });
      }
    }
  } catch {
    // Network error: resolve everything as unknown below.
  }
  for (const id of ids) resolvers.get(id)?.(found.get(id) ?? null);
}

function featuresForId(spotifyId: string): Promise<AudioFeatures | null> {
  let hit = featureCache.get(spotifyId);
  if (!hit) {
    hit = new Promise((resolve) => {
      pending.set(spotifyId, resolve);
      scheduleFlush();
    });
    featureCache.set(spotifyId, hit);
  }
  return hit;
}

export async function fetchAudioFeatures(track: TrackRef): Promise<AudioFeatures | null> {
  const id = track.spotifyId ?? (await resolveSpotifyId(track.artist, track.title));
  return id ? featuresForId(id) : null;
}
