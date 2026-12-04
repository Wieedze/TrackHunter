import type { PlatformResult } from './platform.ts';

export interface TrackInput {
  id: string;
  title: string;
  artist: string;
  label?: string;
  album?: string;
  year?: number;
  genre?: string;
  bpm?: number;
  key?: string;
  isrc?: string;
  duration?: number;
  /** Spotify track ID, when known (Spotify imports) — used for BPM/key lookups. */
  spotifyId?: string;
}

export interface TrackResult {
  input: TrackInput;
  results: PlatformResult[];
  bestMatch?: PlatformResult;
  searchedAt: string;
  status: 'pending' | 'searching' | 'done' | 'error';
}

export interface Playlist {
  id: string;
  name: string;
  source: 'text' | 'csv' | 'spotify_link' | 'youtube_link' | 'soundcloud_link' | 'spotify_oauth' | 'youtube_oauth';
  sourceUrl?: string;
  tracks: TrackResult[];
  createdAt: string;
  updatedAt: string;
}

export interface WishlistItem {
  id: string;
  track: TrackInput;
  targetPlatforms: import('./platform.ts').Platform[];
  addedAt: string;
  lastChecked?: string;
  folderId?: string;
}

export interface WishlistFolder {
  id: string;
  name: string;
  createdAt: string;
}
