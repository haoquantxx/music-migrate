const crypto = require('node:crypto');

function hashSessionId(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId || '')).digest('hex').slice(0, 32);
}

function checkpointStorageKey(session, logicalKey) {
  const actorId = session?.user?.id;
  const scope = actorId || hashSessionId(session?.id);
  const raw = String(logicalKey || '');
  return raw.startsWith(`${scope}:`) ? raw : `${scope}:${raw}`;
}

function storagePlaylistId(userId, source, playlistId) {
  const id = String(playlistId || '');
  if (source === 'youtube' || source === 'spotify') return `${userId}:${source}:${id}`;
  return id;
}

function trackKey(track) {
  const sourceId = String(track?.sourceId || track?.source_id || track?.videoId || track?.id || '').trim();
  if (sourceId) return `src:${sourceId}`.slice(0, 240);
  const isrc = String(track?.isrc || '').trim();
  if (isrc) return `isrc:${isrc}`.slice(0, 240);
  const title = String(track?.title || '').trim().toLowerCase();
  const artist = String(track?.artist || '').trim().toLowerCase();
  return `song:${title}|${artist}`.slice(0, 240);
}

function artistKey(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 200);
}

module.exports = {
  hashSessionId,
  checkpointStorageKey,
  storagePlaylistId,
  trackKey,
  artistKey,
};
