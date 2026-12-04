/**
 * Spotify playlist fetcher using Client Credentials flow.
 * No user login required — works for public playlists only.
 */

export interface SpotifyTrackResult {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  isrc?: string;
  spotifyId?: string;
}

/**
 * Clean up track titles by removing BPM indicators, "Original Mix", etc.
 */
function cleanTitle(title: string): string {
  return title
    .replace(/\s*[\(\[]\s*\d{2,3}\s*[Bb][Pp][Mm]\s*[\)\]]/g, '') // (150 Bpm), [148 BPM]
    .replace(/\s*-\s*\d{2,3}\s*[Bb][Pp][Mm]\s*/g, '')             // - 150 Bpm
    .replace(/\s*\d{2,3}\s*[Bb][Pp][Mm]\s*$/g, '')                 // trailing 150 Bpm
    .replace(/\s*[\(\[]\s*Original Mix\s*[\)\]]/gi, '')             // (Original Mix)
    .replace(/\s*-\s*Original Mix\s*$/gi, '')                       // - Original Mix
    .trim();
}

// In-memory token cache (resets on cold start, which is fine)
let cachedToken: string | null = null;
let tokenExpiresAt = 0;

/**
 * Get a Client Credentials access token from Spotify.
 */
async function getToken(clientId: string, clientSecret: string): Promise<string> {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt) {
    console.log('[Spotify:Token] Using cached token (expires in', Math.round((tokenExpiresAt - now) / 1000), 's)');
    return cachedToken;
  }

  console.log('[Spotify:Token] Requesting new token...');
  console.log('[Spotify:Token] Client ID (first 8 chars):', clientId.slice(0, 8) + '...');
  const basic = btoa(`${clientId}:${clientSecret}`);
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  console.log('[Spotify:Token] Response status:', res.status);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error('[Spotify:Token] Token request failed:', res.status, body);
    throw new Error(`Spotify token request failed: ${res.status} — ${body}`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as any;
  cachedToken = data.access_token;
  // Expire 60s early to avoid edge cases
  tokenExpiresAt = now + (data.expires_in - 60) * 1000;
  console.log('[Spotify:Token] Got token, expires_in:', data.expires_in, 's');
  return cachedToken!;
}

/**
 * Fetch all tracks from a Spotify playlist via the embed page.
 * This bypasses the API playlist endpoint restriction for dev apps.
 */
export async function fetchSpotifyPlaylist(
  playlistId: string,
  _clientId: string,
  _clientSecret: string,
): Promise<SpotifyTrackResult[]> {
  console.log('[Spotify:Playlist] Fetching playlist via embed:', playlistId);

  const res = await fetch(`https://open.spotify.com/embed/playlist/${playlistId}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; TrackHunter/1.0)',
    },
  });

  console.log('[Spotify:Playlist] Embed status:', res.status);

  if (!res.ok) {
    if (res.status === 404) throw new Error('Spotify playlist not found. Is it public?');
    throw new Error(`Spotify embed returned ${res.status}`);
  }

  const html = await res.text();
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/);
  if (!match) {
    console.error('[Spotify:Playlist] Could not find __NEXT_DATA__ in embed page');
    throw new Error('Could not parse Spotify playlist. It may be private or unavailable.');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any;
  try {
    data = JSON.parse(match[1]);
  } catch {
    throw new Error('Failed to parse Spotify embed data.');
  }

  const trackList = data?.props?.pageProps?.state?.data?.entity?.trackList ?? [];
  console.log('[Spotify:Playlist] Found', trackList.length, 'tracks in embed');

  const results: SpotifyTrackResult[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const track of trackList) {
    if (!track.title) continue;

    // subtitle contains artist(s) separated by non-breaking spaces and commas
    const artist = (track.subtitle ?? '').replace(/\u00a0/g, ' ');

    results.push({
      title: cleanTitle(track.title),
      artist,
      duration: track.duration ? Math.round(track.duration / 1000) : undefined,
      spotifyId: typeof track.uri === 'string' ? track.uri.split(':')[2] : undefined,
    });
  }

  console.log('[Spotify:Playlist] Done — total tracks:', results.length);
  return results;
}

/**
 * Fetch a single track from Spotify by ID.
 */
export async function fetchSpotifyTrack(
  trackId: string,
  clientId: string,
  clientSecret: string,
): Promise<SpotifyTrackResult> {
  console.log('[Spotify:Track] Fetching track:', trackId);
  const token = await getToken(clientId, clientSecret);

  const res = await fetch(`https://api.spotify.com/v1/tracks/${trackId}`, {
    headers: { 'Authorization': `Bearer ${token}` },
  });

  console.log('[Spotify:Track] Status:', res.status);

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error('[Spotify:Track] Error:', res.status, body);
    if (res.status === 404) throw new Error('Spotify track not found.');
    throw new Error(`Spotify API returned ${res.status}: ${body}`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const track = (await res.json()) as any;

  return {
    title: cleanTitle(track.name),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    artist: (track.artists ?? []).map((a: any) => a.name).join(', '),
    album: track.album?.name,
    duration: track.duration_ms ? Math.round(track.duration_ms / 1000) : undefined,
    isrc: track.external_ids?.isrc,
    spotifyId: track.id,
  };
}

/**
 * Find the Spotify track ID for an artist + title (Client Credentials search).
 * Returns null unless a result matches both the title and the artist, so the
 * BPM/key looked up from that ID belongs to the right song.
 */
export async function searchSpotifyTrackId(
  title: string,
  artist: string,
  clientId: string,
  clientSecret: string,
): Promise<string | null> {
  const token = await getToken(clientId, clientSecret);
  const mainArtist = artist.split(/,|&| feat\.? | ft\.? | x | vs\.? /i)[0].trim();
  const searchTitle = stripMixSuffix(title);
  const queries = [`track:"${searchTitle}" artist:"${mainArtist}"`, `${mainArtist} ${searchTitle}`];

  for (const q of queries) {
    const res = await fetch(
      `https://api.spotify.com/v1/search?type=track&limit=10&q=${encodeURIComponent(q)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Spotify search returned ${res.status}: ${body.slice(0, 200)}`);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = (await res.json()) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items: any[] = data?.tracks?.items ?? [];
    const match = items.find((t) =>
      titlesMatch(searchTitle, t.name ?? '') &&
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      artistsMatch(artist, (t.artists ?? []).map((a: any) => a.name).join(', ')),
    );
    if (match) return match.id as string;
  }
  return null;
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|feat|ft|featuring)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Track (Original Mix)" / "Track - Extended Mix" → "Track". */
function stripMixSuffix(title: string): string {
  return title
    .replace(/\s*[([][^)\]]*(mix|edit|version|remaster(ed)?|dub)[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+.*(mix|edit|version|remaster(ed)?|dub).*$/i, '')
    .trim() || title;
}

function titlesMatch(query: string, candidate: string): boolean {
  return normalize(stripMixSuffix(query)) === normalize(stripMixSuffix(candidate));
}

/** At least one artist credited on the candidate must appear in the query (handles "A, B" / "A & B"). */
function artistsMatch(query: string, candidate: string): boolean {
  if (!query) return true;
  const split = (s: string) =>
    s.split(/,|&|\band\b|\bx\b|\bvs\.?\b|\bfeat\.?\b|\bft\.?\b/i).map(normalize).filter(Boolean);
  const q = split(query);
  const c = split(candidate);
  if (c.length === 0) return false;
  return c.some((name) => q.includes(name)) || normalize(query) === normalize(candidate);
}

/**
 * Fetch all tracks from a Spotify album by ID.
 */
export async function fetchSpotifyAlbum(
  albumId: string,
  clientId: string,
  clientSecret: string,
): Promise<SpotifyTrackResult[]> {
  console.log('[Spotify:Album] Fetching album:', albumId);
  const token = await getToken(clientId, clientSecret);

  // First get album info for the album name
  const albumRes = await fetch(`https://api.spotify.com/v1/albums/${albumId}`, {
    headers: { 'Authorization': `Bearer ${token}` },
  });

  if (!albumRes.ok) {
    const body = await albumRes.text().catch(() => '');
    if (albumRes.status === 404) throw new Error('Spotify album not found.');
    throw new Error(`Spotify API returned ${albumRes.status}: ${body}`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const album = (await albumRes.json()) as any;
  const albumName = album.name;
  const results: SpotifyTrackResult[] = [];

  for (const track of album.tracks?.items ?? []) {
    results.push({
      title: cleanTitle(track.name),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      artist: (track.artists ?? []).map((a: any) => a.name).join(', '),
      album: albumName,
      duration: track.duration_ms ? Math.round(track.duration_ms / 1000) : undefined,
      spotifyId: track.id,
    });
  }

  console.log('[Spotify:Album] Done — total tracks:', results.length);
  return results;
}
