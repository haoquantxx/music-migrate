const crypto = require('node:crypto');
const {
  cleanSearchInputs,
  extractSpotifyUri,
  formatDuration,
  normalize,
  normalizeIsrc,
  parseDurationMs,
  scoreCandidate,
} = require('./catalog-utils');

const WINDOW_MS = 30_000;
const DEFAULT_RATE_PER_WINDOW = 12;
const DEFAULT_QUOTA_BUDGET = 250;
const LONG_QUOTA_RETRY_SECONDS = 180;
const NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FREE_META_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEEZER_GAP_MS = 140;
const MUSICBRAINZ_GAP_MS = 1100;
const WRITE_BATCH = 100;
const DEFAULT_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

class SpotifyQuotaError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SpotifyQuotaError';
    this.status = 429;
    this.kind = details.kind || 'quota';
    this.reason = details.reason || (this.kind === 'quota' ? 'QUOTA_EXCEEDED' : 'RATE_LIMIT');
    this.retryAfter = details.retryAfter || null;
    this.pausedUntil = details.pausedUntil || null;
  }
}

function classifySpotify429({ status, reason, retryAfterSeconds } = {}) {
  if (Number(status) !== 429) return null;
  if (reason === 'QUOTA_EXCEEDED') return 'quota';
  const retry = Number(retryAfterSeconds);
  if (Number.isFinite(retry) && retry > LONG_QUOTA_RETRY_SECONDS) return 'quota';
  return 'rate';
}

function spotifyField(value) {
  return String(value || '')
    .replace(/["\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function buildSpotifySearchQuery(cleaned) {
  const isrc = normalizeIsrc(cleaned?.isrc);
  if (isrc) return { q: `isrc:${isrc}`, kind: 'isrc' };
  const title = spotifyField(cleaned?.title);
  const artist = spotifyField(cleaned?.artist);
  if (!title && !artist) return null;
  if (title && artist) return { q: `track:"${title}" artist:"${artist}"`, kind: 'text' };
  if (title) return { q: `track:"${title}"`, kind: 'text' };
  return { q: `artist:"${artist}"`, kind: 'text' };
}

function trackIdentity(track = {}) {
  const cleaned = cleanSearchInputs(track);
  const uri = extractSpotifyUri(track.uri || track.videoId || track.id || cleaned.uri || '');
  const isrc = normalizeIsrc(cleaned.isrc || track.isrc);
  const title = normalize(cleaned.title);
  const artist = normalize(cleaned.artist);
  let key = '';
  if (isrc) key = `isrc:${isrc}`;
  else if (uri) key = `uri:${uri}`;
  else if (title || artist) key = `ta:${title}|${artist}`;
  else key = `row:${track.videoId || track.id || 'blank'}`;
  return { cleaned: { ...cleaned, isrc, uri: uri || cleaned.uri || '' }, uri, isrc, title, artist, key };
}

function dedupeTracks(tracks = []) {
  const groups = new Map();
  const order = [];
  for (const track of tracks) {
    const identity = trackIdentity(track);
    if (!groups.has(identity.key)) {
      groups.set(identity.key, { identity, tracks: [] });
      order.push(identity.key);
    }
    groups.get(identity.key).tracks.push(track);
  }
  return {
    unique: order.map((key) => groups.get(key)),
    rows: tracks.length,
    uniqueCount: order.length,
    deduped: Math.max(0, tracks.length - order.length),
  };
}

function optionalMarket(value) {
  const market = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(market) ? market : '';
}

function aliasKeys(identity, query, market = '') {
  const suffix = market ? `|m=${market}` : '';
  const keys = [`id:${identity.key}${suffix}`];
  if (query) keys.push(`q:${query}${suffix}`);
  if (identity.isrc) keys.push(`isrc:${identity.isrc}${suffix}`);
  if (identity.title || identity.artist) keys.push(`ta:${identity.title}|${identity.artist}${suffix}`);
  keys.push(market
    ? JSON.stringify([identity.isrc || '', identity.title || '', identity.artist || '', market])
    : JSON.stringify([identity.isrc || '', identity.title || '', identity.artist || '']));
  return [...new Set(keys)];
}

function isFreeMetaEntry(entry) {
  return Boolean(entry && !Array.isArray(entry.results) && (entry.kind === 'deezer' || entry.kind === 'musicbrainz' || typeof entry.isrc === 'string'));
}

function isCacheEntryUsable(entry, now = Date.now(), negativeTtlMs = NEGATIVE_CACHE_TTL_MS) {
  if (!entry || typeof entry !== 'object') return false;
  if (isFreeMetaEntry(entry)) {
    if (!entry.ts) return false;
    const ttl = entry.isrc ? FREE_META_TTL_MS : negativeTtlMs;
    return now - entry.ts < ttl;
  }
  if (!entry.complete || !Array.isArray(entry.results)) return false;
  if (entry.results.length > 0) return true;
  if (!entry.ts) return false;
  return now - entry.ts < negativeTtlMs;
}

function createMatchCache({
  memory = new Map(),
  now = () => Date.now(),
  loadRemote = async () => null,
  saveRemote = async () => {},
  onLocalWrite = () => {},
  negativeTtlMs = NEGATIVE_CACHE_TTL_MS,
} = {}) {
  async function readKey(key) {
    const local = memory.get(key);
    if (isCacheEntryUsable(local, now(), negativeTtlMs)) return local;
    if (local && isFreeMetaEntry(local) && isCacheEntryUsable(local, now(), negativeTtlMs)) return local;
    const remote = await loadRemote(key);
    if (remote && isCacheEntryUsable(remote, now(), negativeTtlMs)) {
      memory.set(key, remote);
      return remote;
    }
    return null;
  }

  async function getSpotify(identity, query, market = '') {
    for (const key of aliasKeys(identity, query, market)) {
      const entry = await readKey(key);
      if (entry && Array.isArray(entry.results)) {
        return {
          hit: entry.results.length ? 'positive' : 'negative',
          results: entry.results,
          entry,
        };
      }
    }
    return { hit: null, results: null, entry: null };
  }

  function remember(identity, query, entry, meta = {}, market = '') {
    for (const key of aliasKeys(identity, query, market)) {
      memory.set(key, entry);
      void saveRemote(key, entry.kind || 'spotify', entry, meta);
    }
    onLocalWrite();
  }

  return { memory, getSpotify, remember, readKey, saveRemote, onLocalWrite };
}

function mapSpotifyTrack(track) {
  if (!track?.id) return null;
  const durationMs = track.duration_ms || null;
  return {
    id: track.id,
    uri: track.uri || `spotify:track:${track.id}`,
    title: track.name || '',
    artist: (track.artists || []).map((artist) => artist.name).filter(Boolean).join(', '),
    album: track.album?.name || '',
    durationMs,
    duration: formatDuration(durationMs),
    isrc: normalizeIsrc(track.external_ids?.isrc),
    url: track.external_urls?.spotify || (track.id ? `https://open.spotify.com/track/${track.id}` : null),
  };
}

function directUriCandidate(track, identity) {
  const id = identity.uri.slice('spotify:track:'.length);
  const durationMs = parseDurationMs(track.durationMs ?? track.duration);
  return {
    id,
    uri: identity.uri,
    title: track.title || identity.cleaned.title || '',
    artist: track.artist || identity.cleaned.artist || '',
    album: track.album || '',
    durationMs,
    duration: track.duration || formatDuration(durationMs),
    isrc: identity.isrc || '',
    url: `https://open.spotify.com/track/${id}`,
  };
}

function decorateTrack(track, results, extra = {}) {
  const ranked = (results || [])
    .filter(Boolean)
    .map((candidate) => ({ ...candidate, ...scoreCandidate(track, candidate) }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  return {
    ...track,
    alreadyInTarget: Boolean(extra.alreadyInTarget),
    fromCache: Boolean(extra.fromCache),
    match: best && best.score >= 82 ? best : null,
    candidates: ranked.slice(0, 5),
    state: 'resolved',
  };
}

function createFreeCatalog({
  fetchImpl = fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  cache,
  userAgent = 'migrate-music/0.1.0 (personal playlist transfer)',
} = {}) {
  let lastDeezerAt = 0;
  let lastMusicBrainzAt = 0;

  async function paced(kind) {
    const gap = kind === 'musicbrainz' ? MUSICBRAINZ_GAP_MS : DEEZER_GAP_MS;
    const last = kind === 'musicbrainz' ? lastMusicBrainzAt : lastDeezerAt;
    const wait = Math.max(0, last + gap - now());
    if (wait > 0) await sleep(wait);
    const stamp = now();
    if (kind === 'musicbrainz') lastMusicBrainzAt = stamp;
    else lastDeezerAt = stamp;
  }

  function metaKey(kind, identity) {
    return `${kind}|${identity.title}|${identity.artist}`;
  }

  async function readMeta(key) {
    const entry = await cache.readKey(key);
    if (!entry || !isFreeMetaEntry(entry) || !isCacheEntryUsable(entry, now())) return null;
    return entry;
  }

  async function storeMeta(key, entry, identity) {
    cache.memory.set(key, entry);
    if (cache.saveRemote) {
      await cache.saveRemote(key, entry.kind, entry, {
        isrc: entry.isrc || '',
        titleNorm: identity.title,
        artistNorm: identity.artist,
      });
    }
    if (cache.onLocalWrite) cache.onLocalWrite();
  }

  async function fromDeezer(identity) {
    const key = metaKey('dz', identity);
    const cached = await readMeta(key);
    if (cached) return cached.isrc ? { isrc: cached.isrc, durationMs: cached.durationMs || null, source: 'deezer' } : null;
    if (!identity.title) return null;
    try {
      await paced('deezer');
      const q = [identity.cleaned.title, identity.cleaned.artist].filter(Boolean).join(' ');
      const response = await fetchImpl(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`, {
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json', 'User-Agent': userAgent },
      });
      if (!response.ok) return null;
      const data = await response.json();
      const best = (data.data || [])
        .filter((row) => row && row.title)
        .map((row) => {
          const candidate = {
            title: row.title,
            artist: row.artist?.name || '',
            durationMs: row.duration ? Number(row.duration) * 1000 : null,
            isrc: normalizeIsrc(row.isrc),
          };
          return { candidate, ...scoreCandidate(identity.cleaned, candidate) };
        })
        .sort((a, b) => b.score - a.score)[0];
      if (best && best.score >= 82 && best.candidate.isrc) {
        const entry = {
          kind: 'deezer',
          isrc: best.candidate.isrc,
          durationMs: best.candidate.durationMs || identity.cleaned.durationMs || null,
          ts: now(),
        };
        await storeMeta(key, entry, identity);
        return { isrc: entry.isrc, durationMs: entry.durationMs, source: 'deezer' };
      }
      await storeMeta(key, { kind: 'deezer', isrc: '', durationMs: null, ts: now() }, identity);
    } catch {
      return null;
    }
    return null;
  }

  async function fromMusicBrainz(identity) {
    const key = metaKey('mb', identity);
    const cached = await readMeta(key);
    if (cached) return cached.isrc ? { isrc: cached.isrc, durationMs: cached.durationMs || null, source: 'musicbrainz' } : null;
    if (!identity.title) return null;
    try {
      await paced('musicbrainz');
      const parts = [`recording:"${spotifyField(identity.cleaned.title)}"`];
      if (identity.cleaned.artist) parts.push(`artist:"${spotifyField(identity.cleaned.artist)}"`);
      const query = parts.join(' AND ');
      const response = await fetchImpl(
        `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&fmt=json&limit=5`,
        {
          signal: AbortSignal.timeout(8000),
          headers: { Accept: 'application/json', 'User-Agent': userAgent },
        }
      );
      if (!response.ok) return null;
      const data = await response.json();
      const best = (data.recordings || [])
        .map((row) => {
          const artist = (row['artist-credit'] || []).map((credit) => credit.name || credit.artist?.name || '').filter(Boolean).join(', ');
          const candidate = {
            title: row.title || '',
            artist,
            durationMs: row.length || null,
            isrc: normalizeIsrc((row.isrcs || [])[0]),
          };
          return { candidate, ...scoreCandidate(identity.cleaned, candidate) };
        })
        .sort((a, b) => b.score - a.score)[0];
      if (best && best.score >= 82 && best.candidate.isrc) {
        const entry = {
          kind: 'musicbrainz',
          isrc: best.candidate.isrc,
          durationMs: best.candidate.durationMs || identity.cleaned.durationMs || null,
          ts: now(),
        };
        await storeMeta(key, entry, identity);
        return { isrc: entry.isrc, durationMs: entry.durationMs, source: 'musicbrainz' };
      }
      await storeMeta(key, { kind: 'musicbrainz', isrc: '', durationMs: null, ts: now() }, identity);
    } catch {
      return null;
    }
    return null;
  }

  async function enrich(track) {
    const identity = trackIdentity(track);
    if (identity.isrc) return { isrc: identity.isrc, durationMs: identity.cleaned.durationMs, source: 'source' };
    if (identity.uri) return null;
    const deezer = await fromDeezer(identity);
    if (deezer?.isrc) return deezer;
    return fromMusicBrainz(identity);
  }

  return { enrich };
}

function createSpotifyGate({
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
  fetchImpl = fetch,
  maxPerWindow = DEFAULT_RATE_PER_WINDOW,
  windowMs = WINDOW_MS,
  budget = DEFAULT_QUOTA_BUDGET,
  budgetWindowMs = DEFAULT_BUDGET_WINDOW_MS,
  onChange = () => {},
} = {}) {
  const states = new Map();
  const limit = Math.max(1, Math.min(500, Number(maxPerWindow) || DEFAULT_RATE_PER_WINDOW));
  const window = Math.max(1000, Number(windowMs) || WINDOW_MS);
  const planningBudget = Math.max(1, Number(budget) || DEFAULT_QUOTA_BUDGET);
  const budgetWindow = Math.max(60_000, Number(budgetWindowMs) || DEFAULT_BUDGET_WINDOW_MS);

  function hashId(clientId) {
    return crypto.createHash('sha256').update(String(clientId || '__default__')).digest('hex');
  }

  function blankState() {
    return {
      tokens: limit,
      updatedAt: now(),
      stamps: [],
      quotaResetAt: 0,
      callsUsed: 0,
      learnedBudget: null,
      budgetWindowStartedAt: now(),
      blockedUntil: 0,
      high: [],
      low: [],
      pumping: false,
    };
  }

  function getState(clientId) {
    const key = hashId(clientId);
    let state = states.get(key);
    if (!state) {
      state = blankState();
      states.set(key, state);
    }
    return state;
  }

  function effectiveBudget(state) {
    return state.learnedBudget && state.learnedBudget > 0 ? state.learnedBudget : planningBudget;
  }

  function refresh(state) {
    const t = now();
    if (!state.budgetWindowStartedAt) state.budgetWindowStartedAt = t;
    if (state.quotaResetAt && state.quotaResetAt <= t) {
      state.quotaResetAt = 0;
      state.callsUsed = 0;
      state.blockedUntil = 0;
      state.budgetWindowStartedAt = t;
    } else if (t - state.budgetWindowStartedAt >= budgetWindow) {
      state.callsUsed = 0;
      state.budgetWindowStartedAt = t;
    }
    const elapsed = Math.max(0, t - state.updatedAt);
    const rate = limit / window;
    state.tokens = Math.min(limit, state.tokens + elapsed * rate);
    state.updatedAt = t;
    state.stamps = state.stamps.filter((stamp) => t - stamp < window);
  }

  function msUntilToken(state) {
    refresh(state);
    let wait = 0;
    if (state.stamps.length >= limit) wait = Math.max(wait, state.stamps[0] + window - now());
    if (state.tokens < 1) wait = Math.max(wait, Math.ceil((1 - state.tokens) * (window / limit)));
    return wait;
  }

  function takeToken(state) {
    refresh(state);
    state.tokens = Math.max(0, state.tokens - 1);
    state.stamps.push(now());
    state.callsUsed += 1;
    onChange();
  }

  function quotaError(state) {
    const retryAfter = Math.max(1, Math.ceil((state.quotaResetAt - now()) / 1000));
    return new SpotifyQuotaError('Spotify quota is used up. Matching is paused and already matched songs are saved.', {
      kind: 'quota',
      reason: 'QUOTA_EXCEEDED',
      retryAfter,
      pausedUntil: state.quotaResetAt,
    });
  }

  function failWaiters(state, error) {
    const waiting = [...state.high, ...state.low];
    state.high = [];
    state.low = [];
    for (const waiter of waiting) waiter.reject(error);
  }

  function lockQuota(state, retryAfterSeconds) {
    const t = now();
    if (!(state.quotaResetAt > t)) {
      const seconds = Math.max(1, Number(retryAfterSeconds) || 3600);
      state.quotaResetAt = t + seconds * 1000;
      if (state.callsUsed >= 30) {
        const observed = Math.max(1, Math.floor(state.callsUsed * 0.8));
        state.learnedBudget = state.learnedBudget ? Math.min(state.learnedBudget, observed) : observed;
      }
      onChange();
    }
    failWaiters(state, quotaError(state));
    return state.quotaResetAt;
  }

  function pump(state) {
    if (state.pumping) return;
    state.pumping = true;
    (async () => {
      try {
        for (;;) {
          if (!state.high.length && !state.low.length) return;
          refresh(state);
          if (state.quotaResetAt > now()) {
            failWaiters(state, quotaError(state));
            return;
          }
          if (state.blockedUntil > now()) {
            await sleep(state.blockedUntil - now());
            continue;
          }
          const wait = msUntilToken(state);
          if (wait > 0) {
            await sleep(wait);
            continue;
          }
          const next = state.high.shift() || state.low.shift();
          if (!next) return;
          takeToken(state);
          next.resolve();
        }
      } finally {
        state.pumping = false;
        if (state.high.length || state.low.length) pump(state);
      }
    })();
  }

  function take(clientId, priority = 'low') {
    const state = getState(clientId);
    refresh(state);
    if (state.quotaResetAt > now()) return Promise.reject(quotaError(state));
    return new Promise((resolve, reject) => {
      (priority === 'high' ? state.high : state.low).push({ resolve, reject });
      pump(state);
    });
  }

  async function request({ clientId, url, priority = 'low', init = {} } = {}) {
    const state = getState(clientId);
    let attempt = 0;
    while (attempt < 5) {
      await take(clientId, priority);
      const response = await fetchImpl(url, init);
      const text = await response.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { message: text };
      }
      if (response.ok) return data;
      const retryHeader = Number(response.headers.get('Retry-After'));
      const retryAfter = Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : null;
      const reason = data.error?.reason || data.reason || null;
      if (response.status === 429) {
        const kind = classifySpotify429({ status: 429, reason, retryAfterSeconds: retryAfter });
        if (kind === 'quota') {
          const until = lockQuota(state, retryAfter || 3600);
          throw new SpotifyQuotaError('Spotify quota is used up. Matching is paused and already matched songs are saved.', {
            kind: 'quota',
            reason: 'QUOTA_EXCEEDED',
            retryAfter: Math.max(1, Math.ceil((until - now()) / 1000)),
            pausedUntil: until,
          });
        }
        const baseMs = (retryAfter || 1) * 1000;
        const jitter = Math.floor(random() * 250);
        state.blockedUntil = Math.max(state.blockedUntil || 0, now() + baseMs + jitter);
        attempt += 1;
        if (attempt >= 5) {
          throw new SpotifyQuotaError('Spotify asked for a short pause and the request is still waiting.', {
            kind: 'rate',
            reason: 'RATE_LIMIT',
            retryAfter: retryAfter || 1,
            pausedUntil: state.blockedUntil,
          });
        }
        continue;
      }
      const err = new Error(data.error?.message || data.message || `Provider returned ${response.status}`);
      err.status = response.status;
      err.reason = reason;
      throw err;
    }
    throw new SpotifyQuotaError('Spotify asked for a short pause and the request is still waiting.', {
      kind: 'rate',
      reason: 'RATE_LIMIT',
      retryAfter: 1,
    });
  }

  function remainingBudget(clientId) {
    const state = getState(clientId);
    refresh(state);
    return Math.max(0, effectiveBudget(state) - state.callsUsed);
  }

  function quotaPause(clientId) {
    const state = getState(clientId);
    refresh(state);
    if (!(state.quotaResetAt > now())) return null;
    return {
      paused: true,
      pausedUntilMs: state.quotaResetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((state.quotaResetAt - now()) / 1000)),
      reason: 'QUOTA_EXCEEDED',
    };
  }

  function getPublicStatus(clientId) {
    const state = getState(clientId);
    refresh(state);
    const paused = state.quotaResetAt > now();
    return {
      paused,
      pausedUntil: paused ? new Date(state.quotaResetAt).toISOString() : null,
      retryAfterSeconds: paused ? Math.max(1, Math.ceil((state.quotaResetAt - now()) / 1000)) : 0,
      reason: paused ? 'QUOTA_EXCEEDED' : null,
      callsUsed: state.callsUsed,
      budget: effectiveBudget(state),
      remaining: Math.max(0, effectiveBudget(state) - state.callsUsed),
      windowSeconds: Math.round(window / 1000),
      windowLimit: limit,
      windowUsed: state.stamps.length,
      mode: 'development',
      budgetResetsAt: new Date(state.budgetWindowStartedAt + budgetWindow).toISOString(),
    };
  }

  function snapshot(clientId) {
    const state = getState(clientId);
    refresh(state);
    return {
      quotaResetAt: state.quotaResetAt,
      callsUsed: state.callsUsed,
      learnedBudget: state.learnedBudget,
      budgetWindowStartedAt: state.budgetWindowStartedAt,
    };
  }

  function hydrate(clientId, saved = {}) {
    const state = getState(clientId);
    const resetAt = Number(saved.quotaResetAt || saved.quota_reset_at) || 0;
    if (resetAt > state.quotaResetAt) state.quotaResetAt = resetAt;
    const used = Number(saved.callsUsed ?? saved.calls_used);
    if (Number.isFinite(used)) state.callsUsed = Math.max(state.callsUsed, used);
    const learned = Number(saved.learnedBudget ?? saved.learned_budget);
    if (Number.isFinite(learned) && learned > 0) {
      state.learnedBudget = state.learnedBudget ? Math.min(state.learnedBudget, learned) : learned;
    }
    const windowStart = Number(saved.budgetWindowStartedAt ?? saved.budget_window_started_at);
    if (Number.isFinite(windowStart) && windowStart > 0) state.budgetWindowStartedAt = windowStart;
  }

  function exportPersisted() {
    const clients = {};
    for (const [hash, state] of states) {
      clients[hash] = {
        quotaResetAt: state.quotaResetAt || 0,
        callsUsed: state.callsUsed || 0,
        learnedBudget: state.learnedBudget || null,
        budgetWindowStartedAt: state.budgetWindowStartedAt || 0,
      };
    }
    return { clients };
  }

  function importPersisted(blob) {
    const clients = blob?.clients || {};
    for (const [hash, saved] of Object.entries(clients)) {
      let state = states.get(hash);
      if (!state) {
        state = blankState();
        states.set(hash, state);
      }
      state.quotaResetAt = Math.max(state.quotaResetAt, Number(saved.quotaResetAt) || 0);
      state.callsUsed = Math.max(state.callsUsed, Number(saved.callsUsed) || 0);
      if (saved.learnedBudget) {
        state.learnedBudget = state.learnedBudget ? Math.min(state.learnedBudget, Number(saved.learnedBudget)) : Number(saved.learnedBudget);
      }
      const windowStart = Number(saved.budgetWindowStartedAt);
      if (Number.isFinite(windowStart) && windowStart > 0) state.budgetWindowStartedAt = windowStart;
    }
  }

  return {
    request,
    take,
    remainingBudget,
    quotaPause,
    getPublicStatus,
    snapshot,
    hydrate,
    exportPersisted,
    importPersisted,
    hashId,
    budgetWindowMs: budgetWindow,
  };
}

function createCatalogResolver({ cache, freeCatalog, spotifyRequest, clientId, market = '' }) {
  const inflight = new Map();
  const resolvedMarket = optionalMarket(market);

  async function plan(track) {
    const identity = trackIdentity(track);
    if (identity.uri) {
      return { action: 'done', identity, results: [directUriCandidate(track, identity)], fromCache: false, spotifyCalls: 0 };
    }
    const cached = await cache.getSpotify(identity, null, resolvedMarket);
    if (cached.hit === 'positive' || cached.hit === 'negative') {
      return { action: 'done', identity, results: cached.results, fromCache: true, spotifyCalls: 0 };
    }
    return { action: 'search', identity };
  }

  async function searchOne(track, identity) {
    let source = track;
    let effective = identity;
    if (!identity.isrc && freeCatalog) {
      const found = await freeCatalog.enrich(track);
      if (found?.isrc) {
        source = { ...track, isrc: found.isrc, durationMs: track.durationMs || found.durationMs || null };
        effective = trackIdentity(source);
        const again = await cache.getSpotify(effective, null, resolvedMarket);
        if (again.hit) {
          return { results: again.results, fromCache: true, spotifyCalls: 0, identity: effective };
        }
      }
    }
    const query = buildSpotifySearchQuery(effective.cleaned);
    if (!query) return { results: [], fromCache: false, spotifyCalls: 0, identity: effective };
    const exact = await cache.getSpotify(effective, query.q, resolvedMarket);
    if (exact.hit) return { results: exact.results, fromCache: true, spotifyCalls: 0, identity: effective };
    const data = await spotifyRequest({ query: query.q, clientId, market: resolvedMarket });
    const results = (data.tracks?.items || []).map(mapSpotifyTrack).filter(Boolean);
    const entry = { complete: true, ts: Date.now(), results, negative: results.length === 0, query: query.q, market: resolvedMarket };
    cache.remember(effective, query.q, entry, {
      isrc: effective.isrc || '',
      titleNorm: effective.title,
      artistNorm: effective.artist,
    }, resolvedMarket);
    return { results, fromCache: false, spotifyCalls: 1, identity: effective };
  }

  function resolve(track) {
    const identity = trackIdentity(track);
    if (inflight.has(identity.key)) return inflight.get(identity.key);
    const run = (async () => {
      const planned = await plan(track);
      if (planned.action === 'done') return planned;
      return searchOne(track, planned.identity);
    })();
    inflight.set(identity.key, run);
    run.then(
      () => {
        if (inflight.get(identity.key) === run) inflight.delete(identity.key);
      },
      () => {
        if (inflight.get(identity.key) === run) inflight.delete(identity.key);
      }
    );
    return run;
  }

  return { plan, resolve };
}

function estimateMigrationCost({ searchCalls = 0, playlistCount = 0, matchedTracks = 0 } = {}) {
  const createCalls = playlistCount > 0 ? playlistCount * 2 : 0;
  const writeCalls = matchedTracks > 0 ? Math.ceil(matchedTracks / WRITE_BATCH) : playlistCount > 0 ? Math.ceil(Math.max(searchCalls, 1) / WRITE_BATCH) : 0;
  const plannedWrites = createCalls + writeCalls;
  return {
    searchCalls,
    writeCalls: plannedWrites,
    totalCalls: searchCalls + plannedWrites,
  };
}

function planBudgetChunk({ estimate, remaining }) {
  const totalCalls = estimate?.totalCalls || 0;
  const searchCalls = estimate?.searchCalls || 0;
  const writeCalls = estimate?.writeCalls || 0;
  if (totalCalls <= remaining) {
    return {
      chunked: false,
      searchBudget: searchCalls,
      message: `This migration needs about ${totalCalls} Spotify calls. ${remaining} remain in the current budget.`,
    };
  }
  const reservedWrites = Math.min(writeCalls, Math.max(0, remaining));
  const searchBudget = Math.max(0, remaining - reservedWrites);
  return {
    chunked: true,
    searchBudget,
    message: `This migration needs about ${totalCalls} Spotify calls and ${remaining} remain in the current budget, so it will run in chunks. This chunk searches about ${searchBudget} songs, then the rest stays saved.`,
  };
}

function summarizeJob(job) {
  let rows = 0;
  let resolved = 0;
  let pending = 0;
  let matched = 0;
  for (const playlist of job.playlists || []) {
    for (const track of playlist.tracks || []) {
      rows += 1;
      if (track.state === 'resolved') {
        resolved += 1;
        if (track.match) matched += 1;
      } else pending += 1;
    }
  }
  return { rows, resolved, pending, matched };
}

function buildNotice(job) {
  const summary = summarizeJob(job);
  if (job.status === 'completed') {
    return `Matching finished. ${summary.matched} songs are ready to put on a playlist.`;
  }
  if (job.pauseReason === 'quota') {
    const when = job.pausedUntil ? `until ${job.pausedUntil}` : 'until Spotify resets the quota';
    return `Spotify quota is used up. Matching is paused ${when}. ${summary.resolved} songs are already matched and nothing was discarded.`;
  }
  if (job.pauseReason === 'budget') {
    const when = job.pausedUntil ? ` The next chunk can start after ${job.pausedUntil}.` : '';
    return `${job.estimate?.message || 'This migration is running in chunks so it stays inside the Spotify budget.'}${when}`;
  }
  if (job.pauseReason === 'rate') {
    return `Spotify asked for a short pause. Matching will continue automatically. ${summary.resolved} songs are already matched.`;
  }
  if (job.pauseReason === 'spotify_signed_out') {
    return 'Spotify is not connected. Sign in again and this migration will continue from the songs already matched.';
  }
  if (job.pauseReason === 'restart') {
    return 'The server restarted. This migration will continue from the songs already matched.';
  }
  if (job.estimate?.chunked) return job.estimate.message;
  return `${summary.resolved} songs matched, ${summary.pending} still waiting.`;
}

function publicCandidate(candidate) {
  if (!candidate) return null;
  return {
    id: candidate.id || null,
    uri: candidate.uri || '',
    title: candidate.title || '',
    artist: candidate.artist || '',
    album: candidate.album || '',
    durationMs: candidate.durationMs || null,
    duration: candidate.duration || '',
    isrc: candidate.isrc || '',
    url: candidate.url || null,
    score: candidate.score,
    titleScore: candidate.titleScore,
    artistScore: candidate.artistScore,
    isrcMatch: candidate.isrcMatch,
    durationDiffMs: candidate.durationDiffMs,
    matchQuality: candidate.matchQuality,
  };
}

function publicMigrationView(job, { includeTracks = false } = {}) {
  const summary = summarizeJob(job);
  return {
    id: job.id,
    status: job.status,
    pauseReason: job.pauseReason || null,
    pausedUntil: job.pausedUntil || null,
    notice: job.notice || buildNotice(job),
    destination: job.destination,
    source: job.source,
    resolved: summary.resolved,
    pending: summary.pending,
    matched: summary.matched,
    total: summary.rows,
    uniqueTracks: job.uniqueTracks || 0,
    deduped: job.deduped || 0,
    estimate: job.estimate || null,
    playlists: (job.playlists || []).map((playlist) => {
      const ready = playlist.tracks.filter((track) => track.match?.uri && !(playlist.writtenUris || []).includes(track.match.uri));
      return {
        playlistId: playlist.playlistId,
        title: playlist.title,
        resolved: playlist.tracks.filter((track) => track.state === 'resolved').length,
        pending: playlist.tracks.filter((track) => track.state !== 'resolved').length,
        matched: playlist.tracks.filter((track) => track.match).length,
        readyCount: ready.length,
        spotifyPlaylistId: playlist.spotifyPlaylistId || null,
        url: playlist.url || null,
        ...(includeTracks
          ? {
              tracks: playlist.tracks.map((track) => ({
                id: track.id,
                videoId: track.videoId,
                title: track.title,
                artist: track.artist || '',
                album: track.album || '',
                duration: track.duration || '',
                durationMs: track.durationMs || null,
                isrc: track.isrc || '',
                uri: track.uri || '',
                state: track.state || 'pending',
                fromCache: Boolean(track.fromCache),
                alreadyInTarget: Boolean(track.alreadyInTarget),
                match: publicCandidate(track.match),
                candidates: (track.candidates || []).slice(0, 5).map(publicCandidate),
              })),
            }
          : {}),
      };
    }),
    updatedAt: job.updatedAt || null,
  };
}

function stampJob(job, now) {
  const summary = summarizeJob(job);
  job.resolved = summary.resolved;
  job.pending = summary.pending;
  job.matched = summary.matched;
  job.total = summary.rows;
  job.updatedAt = new Date(now).toISOString();
  job.notice = buildNotice(job);
  return job;
}

function pauseJob(job, { reason, pausedUntilMs, now }) {
  job.status = 'paused';
  job.pauseReason = reason;
  job.pausedUntilMs = pausedUntilMs || null;
  job.pausedUntil = pausedUntilMs ? new Date(pausedUntilMs).toISOString() : null;
  return stampJob(job, now);
}

function unwrittenUris(playlist) {
  const written = new Set(playlist.writtenUris || []);
  const uris = [];
  for (const track of playlist.tracks) {
    const uri = track.match?.uri;
    if (!uri || written.has(uri) || uris.includes(uri)) continue;
    uris.push(uri);
  }
  return uris;
}

async function flushWrites(job, hooks, options = {}) {
  const force = Boolean(options.force);
  if (!job.write) return 'skipped';
  for (const playlist of job.playlists) {
    const complete = playlist.tracks.every((track) => track.state === 'resolved');
    for (;;) {
      const uris = unwrittenUris(playlist);
      if (!uris.length) break;
      if (uris.length < WRITE_BATCH && !force && !complete) break;
      const batch = uris.slice(0, WRITE_BATCH);
      if (hooks.quotaPause?.()) return 'paused';
      try {
        const result = await hooks.writePlaylist({
          name: playlist.title,
          uris: batch,
          playlistId: playlist.spotifyPlaylistId || null,
        });
        if (result?.paused) return 'paused';
        playlist.spotifyPlaylistId = result?.id || playlist.spotifyPlaylistId || null;
        playlist.url = result?.url || playlist.url || null;
        playlist.writtenUris = [...(playlist.writtenUris || []), ...batch];
      } catch (error) {
        if (error?.kind === 'quota' || error?.reason === 'QUOTA_EXCEEDED') return 'paused';
        throw error;
      }
      if (batch.length < WRITE_BATCH) break;
    }
  }
  return 'done';
}

function budgetPause(job, hooks, now) {
  job.callsUsedAtPause = hooks.callsUsed ? hooks.callsUsed() : null;
  const resetAt = hooks.budgetResetsAt ? hooks.budgetResetsAt() : null;
  return pauseJob(job, { reason: 'budget', pausedUntilMs: resetAt || null, now });
}

function applyResolved(job, key, results, extra = {}) {
  for (const playlist of job.playlists) {
    for (let index = 0; index < playlist.tracks.length; index += 1) {
      const track = playlist.tracks[index];
      if (trackIdentity(track).key !== key || track.state === 'resolved') continue;
      const withIsrc = extra.isrc && !track.isrc ? { ...track, isrc: extra.isrc } : track;
      playlist.tracks[index] = decorateTrack(withIsrc, results, extra);
    }
  }
}

async function runMigration(job, hooks) {
  const now = () => (hooks.now ? hooks.now() : Date.now());
  if (hooks.quotaPause?.()) {
    const pause = hooks.quotaPause();
    pauseJob(job, { reason: 'quota', pausedUntilMs: pause.pausedUntilMs, now: now() });
    if (hooks.onUpdate) await hooks.onUpdate(job);
    return job;
  }
  job.status = 'running';
  job.pauseReason = null;
  stampJob(job, now());
  if (hooks.onUpdate) await hooks.onUpdate(job);

  const pending = [];
  const seen = new Set();
  for (const playlist of job.playlists) {
    for (const track of playlist.tracks) {
      if (track.state === 'resolved') continue;
      const identity = trackIdentity(track);
      if (seen.has(identity.key)) continue;
      seen.add(identity.key);
      pending.push(track);
    }
  }

  let searches = 0;
  for (const track of pending) {
    if (hooks.quotaPause?.()) {
      await flushWrites(job, hooks, { force: true });
      pauseJob(job, { reason: 'quota', pausedUntilMs: hooks.quotaPause().pausedUntilMs, now: now() });
      if (hooks.onUpdate) await hooks.onUpdate(job);
      return job;
    }
    const planned = await hooks.plan(track);
    if (planned.action === 'done') {
      applyResolved(job, planned.identity.key, planned.results, { fromCache: planned.fromCache });
      stampJob(job, now());
      if (hooks.onUpdate) await hooks.onUpdate(job);
      continue;
    }
    const remaining = hooks.remainingBudget ? hooks.remainingBudget() : Infinity;
    const cap = job.estimate?.chunked ? job.estimate.searchBudget : Infinity;
    if (searches >= cap || remaining < 1) {
      const wrote = await flushWrites(job, hooks, { force: true });
      if (wrote === 'paused') {
        pauseJob(job, { reason: 'quota', pausedUntilMs: hooks.quotaPause?.()?.pausedUntilMs || null, now: now() });
      } else {
        budgetPause(job, hooks, now());
      }
      if (hooks.onUpdate) await hooks.onUpdate(job);
      return job;
    }
    const wrote = await flushWrites(job, hooks);
    if (wrote === 'paused') {
      pauseJob(job, { reason: 'quota', pausedUntilMs: hooks.quotaPause?.()?.pausedUntilMs || null, now: now() });
      if (hooks.onUpdate) await hooks.onUpdate(job);
      return job;
    }
    try {
      const key = trackIdentity(track).key;
      const result = await hooks.search(track);
      searches += result.spotifyCalls || 0;
      applyResolved(job, key, result.results, {
        fromCache: result.fromCache,
        isrc: result.identity?.isrc || '',
      });
      stampJob(job, now());
      if (hooks.onUpdate) await hooks.onUpdate(job);
    } catch (error) {
      if (error?.kind === 'quota' || error?.reason === 'QUOTA_EXCEEDED') {
        await flushWrites(job, hooks, { force: true });
        pauseJob(job, {
          reason: 'quota',
          pausedUntilMs: error.pausedUntil || hooks.quotaPause?.()?.pausedUntilMs || null,
          now: now(),
        });
        if (hooks.onUpdate) await hooks.onUpdate(job);
        return job;
      }
      if (error?.kind === 'rate') {
        await flushWrites(job, hooks, { force: true });
        pauseJob(job, {
          reason: 'rate',
          pausedUntilMs: error.pausedUntil || now() + (error.retryAfter || 1) * 1000,
          now: now(),
        });
        if (hooks.onUpdate) await hooks.onUpdate(job);
        return job;
      }
      throw error;
    }
  }

  const wrote = await flushWrites(job, hooks, { force: true });
  if (wrote === 'paused') {
    pauseJob(job, { reason: 'quota', pausedUntilMs: hooks.quotaPause?.()?.pausedUntilMs || null, now: now() });
    if (hooks.onUpdate) await hooks.onUpdate(job);
    return job;
  }
  const summary = summarizeJob(job);
  if (summary.pending > 0) {
    budgetPause(job, hooks, now());
  } else {
    job.status = 'completed';
    job.pauseReason = null;
    job.pausedUntil = null;
    job.pausedUntilMs = null;
    stampJob(job, now());
  }
  if (hooks.onUpdate) await hooks.onUpdate(job);
  return job;
}

function newMigrationId() {
  return `mig_${crypto.randomBytes(9).toString('base64url')}`;
}

function migrationVisible(job, { sessionId, spotifyUserId } = {}) {
  if (!job) return false;
  if (sessionId && job.sessionId === sessionId) return true;
  return Boolean(spotifyUserId && job.spotifyUserId && job.spotifyUserId === spotifyUserId);
}

function reattachMigrationJobs(jobs, { sessionId, spotifyUserId } = {}) {
  if (!sessionId || !spotifyUserId) return [];
  const moved = [];
  for (const job of jobs || []) {
    if (job.spotifyUserId === spotifyUserId && job.sessionId !== sessionId) {
      job.sessionId = sessionId;
      moved.push(job.id);
    }
  }
  return moved;
}

module.exports = {
  WINDOW_MS,
  DEFAULT_RATE_PER_WINDOW,
  DEFAULT_QUOTA_BUDGET,
  LONG_QUOTA_RETRY_SECONDS,
  NEGATIVE_CACHE_TTL_MS,
  WRITE_BATCH,
  DEFAULT_BUDGET_WINDOW_MS,
  SpotifyQuotaError,
  optionalMarket,
  classifySpotify429,
  buildSpotifySearchQuery,
  trackIdentity,
  dedupeTracks,
  aliasKeys,
  isCacheEntryUsable,
  createMatchCache,
  createFreeCatalog,
  createSpotifyGate,
  createCatalogResolver,
  estimateMigrationCost,
  planBudgetChunk,
  summarizeJob,
  publicMigrationView,
  buildNotice,
  decorateTrack,
  runMigration,
  newMigrationId,
  mapSpotifyTrack,
  migrationVisible,
  reattachMigrationJobs,
};
