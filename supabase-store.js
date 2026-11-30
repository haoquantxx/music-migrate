const crypto = require('node:crypto');
const { currentSession } = require('./request-context');

function hashSessionId(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId || '')).digest('hex').slice(0, 32);
}

function normalizeActor(user) {
  if (!user) return null;
  const id = String(user.id || user.userId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return null;
  return {
    id,
    accessToken: typeof user.accessToken === 'string' ? user.accessToken : '',
  };
}

function actingUser(explicit) {
  return normalizeActor(explicit) || normalizeActor(currentSession()?.user);
}

/**
 * Zero-dependency Supabase PostgREST persistence adapter for migrate.
 * Uses Node's built-in fetch against `${SUPABASE_URL}/rest/v1/*` with SUPABASE_SERVICE_ROLE_KEY.
 * OAuth tokens stay strictly in server RAM; Supabase persists shared match caches,
 * transfer/rollback history, quota cooldowns, and partial migration checkpoints.
 */
function createSupabaseStore(options = {}) {
  let lastWarnAt = 0;

  function getConfig() {
    const rawUrl = options.url !== undefined ? options.url : process.env.SUPABASE_URL;
    const rawKey =
      options.serviceRoleKey !== undefined
        ? options.serviceRoleKey
        : process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    const rawAnon = options.anonKey !== undefined ? options.anonKey : process.env.SUPABASE_ANON_KEY;
    const baseUrl = String(rawUrl || '').trim().replace(/\/+$/, '');
    const key = String(rawKey || '').trim();
    const anonKey = String(rawAnon || '').trim();
    return { baseUrl, key, anonKey, configured: Boolean(baseUrl && key) };
  }

  function warnOnce(label, error) {
    if (Date.now() - lastWarnAt > 30000) {
      lastWarnAt = Date.now();
      console.warn(`[supabase] ${label}:`, error?.message || error);
    }
  }

  async function rest(pathname, fetchOpts = {}, actor = null) {
    const { baseUrl, key, anonKey, configured } = getConfig();
    if (!configured) return null;
    const userToken = actor?.accessToken || '';
    const useUser = Boolean(userToken && anonKey);
    const apiKey = useUser ? anonKey : key;
    if (!apiKey) return null;
    const url = `${baseUrl}/rest/v1/${pathname.replace(/^\/+/, '')}`;
    const isJwtKey = apiKey.split('.').length === 3;
    const response = await fetch(url, {
      ...fetchOpts,
      signal: AbortSignal.timeout(6000),
      headers: {
        apikey: apiKey,
        ...(useUser ? { Authorization: `Bearer ${userToken}` } : isJwtKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...(fetchOpts.body ? { 'Content-Type': 'application/json' } : {}),
        ...fetchOpts.headers,
      },
    });
    if (!response.ok) {
      const msg = await response.text().catch(() => '');
      throw new Error(`Supabase REST ${response.status}: ${msg.slice(0, 160)}`);
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  function getStatus() {
    const { baseUrl, configured } = getConfig();
    let host = null;
    if (configured) {
      try {
        host = new URL(baseUrl).host;
      } catch {
        host = baseUrl;
      }
    }
    return {
      configured,
      host,
      backend: configured ? 'supabase+local' : 'local-file',
    };
  }

  async function warmCache(targetMap, limit = 800) {
    if (!getConfig().configured || !targetMap) return 0;
    try {
      const rows = await rest(
        `track_match_cache?select=cache_key,payload&order=updated_at.desc&limit=${Number(limit) || 800}`
      );
      if (!Array.isArray(rows)) return 0;
      let loaded = 0;
      for (const row of rows) {
        if (row?.cache_key && row.payload && !targetMap.has(row.cache_key)) {
          targetMap.set(row.cache_key, row.payload);
          loaded += 1;
        }
      }
      return loaded;
    } catch (error) {
      warnOnce('warmCache', error);
      return 0;
    }
  }

  async function getCachedEntry(cacheKey) {
    if (!getConfig().configured || !cacheKey) return null;
    try {
      const rows = await rest(
        `track_match_cache?cache_key=eq.${encodeURIComponent(cacheKey)}&select=payload&limit=1`
      );
      return rows?.[0]?.payload || null;
    } catch (error) {
      warnOnce('getCachedEntry', error);
      return null;
    }
  }

  async function upsertCacheEntry(cacheKey, kind, payload, meta = {}) {
    if (!getConfig().configured || !cacheKey) return false;
    try {
      await rest('track_match_cache?on_conflict=cache_key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          cache_key: cacheKey,
          kind: kind || 'spotify',
          isrc: meta.isrc || '',
          title_norm: meta.titleNorm || '',
          artist_norm: meta.artistNorm || '',
          payload,
          updated_at: new Date().toISOString(),
        }),
      });
      return true;
    } catch (error) {
      warnOnce('upsertCacheEntry', error);
      return false;
    }
  }

  async function recordTransfer(sessionId, tx, user) {
    if (!getConfig().configured || !sessionId || !tx?.txId) return false;
    const actor = actingUser(user);
    try {
      await rest('transfer_history?on_conflict=tx_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          tx_id: tx.txId,
          session_id: hashSessionId(sessionId),
          ...(actor ? { user_id: actor.id } : {}),
          destination: tx.destination,
          action: tx.action,
          playlist_id: tx.playlistId || null,
          playlist_name: tx.playlistName,
          playlist_url: tx.url || null,
          added_uris: tx.addedUris || [],
          added_count: tx.addedCount || 0,
          skipped_existing: tx.skippedExisting || 0,
          rolled_back: Boolean(tx.rolledBack),
          created_at: tx.timestamp || new Date().toISOString(),
        }),
      }, actor);
      return true;
    } catch (error) {
      warnOnce('recordTransfer', error);
      return false;
    }
  }

  async function listTransfers(sessionId, limit = 100, user) {
    if (!getConfig().configured || !sessionId) return null;
    const actor = actingUser(user);
    try {
      const sid = hashSessionId(sessionId);
      const scope = actor
        ? `user_id=eq.${encodeURIComponent(actor.id)}`
        : `session_id=eq.${encodeURIComponent(sid)}`;
      const rows = await rest(
        `transfer_history?${scope}&order=created_at.desc&limit=${Number(limit) || 100}`,
        {},
        actor
      );
      if (!Array.isArray(rows)) return null;
      return rows.map((r) => ({
        txId: r.tx_id,
        timestamp: r.created_at,
        rolledBack: Boolean(r.rolled_back),
        destination: r.destination,
        action: r.action,
        playlistId: r.playlist_id,
        playlistName: r.playlist_name,
        url: r.playlist_url,
        addedUris: Array.isArray(r.added_uris) ? r.added_uris : [],
        addedCount: r.added_count || 0,
        skippedExisting: r.skipped_existing || 0,
      }));
    } catch (error) {
      warnOnce('listTransfers', error);
      return null;
    }
  }

  async function findTransfer(txId, sessionId, user) {
    if (!getConfig().configured || !txId || !sessionId) return null;
    const actor = actingUser(user);
    try {
      const sid = hashSessionId(sessionId);
      const scope = actor
        ? `user_id=eq.${encodeURIComponent(actor.id)}`
        : `session_id=eq.${encodeURIComponent(sid)}`;
      const rows = await rest(
        `transfer_history?tx_id=eq.${encodeURIComponent(txId)}&${scope}&limit=1`,
        {},
        actor
      );
      const r = rows?.[0];
      if (!r) return null;
      return {
        txId: r.tx_id,
        timestamp: r.created_at,
        rolledBack: Boolean(r.rolled_back),
        destination: r.destination,
        action: r.action,
        playlistId: r.playlist_id,
        playlistName: r.playlist_name,
        url: r.playlist_url,
        addedUris: Array.isArray(r.added_uris) ? r.added_uris : [],
        addedCount: r.added_count || 0,
        skippedExisting: r.skipped_existing || 0,
      };
    } catch (error) {
      warnOnce('findTransfer', error);
      return null;
    }
  }

  async function markRolledBack(txId, sessionId, user) {
    if (!getConfig().configured || !txId || !sessionId) return false;
    const actor = actingUser(user);
    try {
      const sid = hashSessionId(sessionId);
      const scope = actor
        ? `user_id=eq.${encodeURIComponent(actor.id)}`
        : `session_id=eq.${encodeURIComponent(sid)}`;
      await rest(
        `transfer_history?tx_id=eq.${encodeURIComponent(txId)}&${scope}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ rolled_back: true }),
        },
        actor
      );
      return true;
    } catch (error) {
      warnOnce('markRolledBack', error);
      return false;
    }
  }

  async function loadQuotaStates(quotaMap) {
    if (!getConfig().configured || !quotaMap) return 0;
    try {
      const rows = await rest(
        `spotify_quota_states?quota_reset_at=gt.${Date.now()}&select=client_id,quota_reset_at`
      );
      if (!Array.isArray(rows)) return 0;
      let count = 0;
      for (const row of rows) {
        const key = row.client_id || '__default__';
        const prev = quotaMap.get(key) || { retryAt: 0, quotaResetAt: 0, lastRequestAt: 0, queue: Promise.resolve() };
        prev.quotaResetAt = Math.max(prev.quotaResetAt, Number(row.quota_reset_at) || 0);
        quotaMap.set(key, prev);
        count += 1;
      }
      return count;
    } catch (error) {
      warnOnce('loadQuotaStates', error);
      return 0;
    }
  }

  async function saveQuotaReset(clientId, quotaResetAt) {
    if (!getConfig().configured) return false;
    const key = clientId || '__default__';
    try {
      await rest('spotify_quota_states?on_conflict=client_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          client_id: key,
          quota_reset_at: Number(quotaResetAt) || 0,
          updated_at: new Date().toISOString(),
        }),
      });
      return true;
    } catch (error) {
      warnOnce('saveQuotaReset', error);
      return false;
    }
  }

  async function saveCheckpoint(sessionId, checkpoint, user) {
    if (!getConfig().configured || !sessionId || !checkpoint?.playlistId) return false;
    const actor = actingUser(user);
    const sid = hashSessionId(sessionId);
    const scope = actor?.id || sid;
    const rawKey = checkpoint.checkpointKey || `${checkpoint.destination}:${checkpoint.source}:${checkpoint.playlistId}`;
    const ckKey = rawKey.startsWith(`${scope}:`) ? rawKey : `${scope}:${rawKey}`;
    try {
      await rest('migration_checkpoints?on_conflict=checkpoint_key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          checkpoint_key: ckKey,
          session_id: sid,
          ...(actor ? { user_id: actor.id } : {}),
          source: checkpoint.source,
          playlist_id: checkpoint.playlistId,
          playlist_title: checkpoint.title || '',
          destination: checkpoint.destination,
          matched_tracks: checkpoint.tracks || [],
          total_tracks: checkpoint.totalSourceTracks || 0,
          stopped_at: checkpoint.stoppedAtIndex || 0,
          updated_at: new Date().toISOString(),
        }),
      }, actor);
      return true;
    } catch (error) {
      warnOnce('saveCheckpoint', error);
      return false;
    }
  }

  async function listCheckpoints(sessionId, limit = 20, user) {
    if (!getConfig().configured || !sessionId) return null;
    const actor = actingUser(user);
    try {
      const sid = hashSessionId(sessionId);
      const scopeId = actor?.id || sid;
      const scope = actor
        ? `user_id=eq.${encodeURIComponent(actor.id)}`
        : `session_id=eq.${encodeURIComponent(sid)}`;
      const rows = await rest(
        `migration_checkpoints?${scope}&order=updated_at.desc&limit=${Number(limit) || 20}`,
        {},
        actor
      );
      if (!Array.isArray(rows)) return null;
      return rows.map((r) => ({
        checkpointKey: String(r.checkpoint_key || '').startsWith(`${scopeId}:`)
          ? String(r.checkpoint_key).slice(scopeId.length + 1)
          : r.checkpoint_key,
        source: r.source,
        playlistId: r.playlist_id,
        title: r.playlist_title,
        destination: r.destination,
        tracks: Array.isArray(r.matched_tracks) ? r.matched_tracks : [],
        matched: (Array.isArray(r.matched_tracks) ? r.matched_tracks : []).filter((t) => t.match).length,
        unmatched: (Array.isArray(r.matched_tracks) ? r.matched_tracks : []).filter((t) => !t.match).length,
        totalSourceTracks: r.total_tracks || 0,
        stoppedAtIndex: r.stopped_at || 0,
        partial: true,
        updatedAt: r.updated_at,
      }));
    } catch (error) {
      warnOnce('listCheckpoints', error);
      return null;
    }
  }

  async function deleteCheckpoint(checkpointKey, sessionId, user) {
    if (!getConfig().configured || !checkpointKey || !sessionId) return false;
    const actor = actingUser(user);
    try {
      const sid = hashSessionId(sessionId);
      const scopeId = actor?.id || sid;
      const fullKey = String(checkpointKey).startsWith(`${scopeId}:`) ? checkpointKey : `${scopeId}:${checkpointKey}`;
      const scope = actor
        ? `user_id=eq.${encodeURIComponent(actor.id)}`
        : `session_id=eq.${encodeURIComponent(sid)}`;
      await rest(
        `migration_checkpoints?checkpoint_key=eq.${encodeURIComponent(fullKey)}&${scope}`,
        {
          method: 'DELETE',
          headers: { Prefer: 'return=minimal' },
        },
        actor
      );
      return true;
    } catch (error) {
      warnOnce('deleteCheckpoint', error);
      return false;
    }
  }

  async function savePlaylist(user, playlist) {
    const actor = actingUser(user);
    if (!getConfig().configured || !actor || !playlist?.id) return false;
    try {
      await rest('user_playlists?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: String(playlist.id).slice(0, 80),
          user_id: actor.id,
          source: String(playlist.source || 'file').slice(0, 40),
          title: String(playlist.title || 'Playlist').slice(0, 200),
          tracks: Array.isArray(playlist.tracks) ? playlist.tracks.slice(0, 2000) : [],
          updated_at: new Date().toISOString(),
        }),
      }, actor);
      return true;
    } catch (error) {
      warnOnce('savePlaylist', error);
      return false;
    }
  }

  async function listPlaylists(user, limit = 100) {
    const actor = actingUser(user);
    if (!getConfig().configured || !actor) return null;
    try {
      const rows = await rest(
        `user_playlists?user_id=eq.${encodeURIComponent(actor.id)}&select=id,source,title,tracks&order=updated_at.desc&limit=${Number(limit) || 100}`,
        {},
        actor
      );
      if (!Array.isArray(rows)) return null;
      return rows.map((row) => ({
        id: row.id,
        source: row.source,
        title: row.title,
        tracks: Array.isArray(row.tracks) ? row.tracks : [],
      }));
    } catch (error) {
      warnOnce('listPlaylists', error);
      return null;
    }
  }

  async function saveSortResult(user, result) {
    const actor = actingUser(user);
    if (!getConfig().configured || !actor || !result?.kind) return false;
    try {
      await rest('sort_results', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          id: result.id || crypto.randomBytes(9).toString('base64url'),
          user_id: actor.id,
          source: String(result.source || '').slice(0, 40),
          playlist_id: result.playlistId ? String(result.playlistId).slice(0, 200) : null,
          playlist_title: String(result.playlistTitle || '').slice(0, 200),
          kind: String(result.kind).slice(0, 24),
          payload: result.payload && typeof result.payload === 'object' ? result.payload : {},
        }),
      }, actor);
      return true;
    } catch (error) {
      warnOnce('saveSortResult', error);
      return false;
    }
  }

  async function getPreferences(user) {
    const actor = actingUser(user);
    if (!getConfig().configured || !actor) return '';
    try {
      const rows = await rest(
        `user_preferences?user_id=eq.${encodeURIComponent(actor.id)}&select=preferences&limit=1`,
        {},
        actor
      );
      return String(rows?.[0]?.preferences || '');
    } catch (error) {
      warnOnce('getPreferences', error);
      return '';
    }
  }

  async function savePreferences(user, text) {
    const actor = actingUser(user);
    if (!getConfig().configured || !actor) return false;
    try {
      await rest('user_preferences?on_conflict=user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: actor.id,
          preferences: String(text || '').slice(0, 8000),
          updated_at: new Date().toISOString(),
        }),
      }, actor);
      return true;
    } catch (error) {
      warnOnce('savePreferences', error);
      return false;
    }
  }

  async function saveServiceLink(user, link) {
    const actor = actingUser(user);
    const provider = link?.provider === 'google' ? 'youtube' : link?.provider;
    if (!getConfig().configured || !actor || !['spotify', 'youtube', 'apple'].includes(provider)) return false;
    try {
      await rest('user_service_links?on_conflict=user_id,provider', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: actor.id,
          provider,
          account_label: String(link.accountLabel || '').slice(0, 200),
          external_id: String(link.externalId || '').slice(0, 120),
          updated_at: new Date().toISOString(),
        }),
      }, actor);
      return true;
    } catch (error) {
      warnOnce('saveServiceLink', error);
      return false;
    }
  }

  async function listServiceLinks(user) {
    const actor = actingUser(user);
    if (!getConfig().configured || !actor) return {};
    try {
      const rows = await rest(
        `user_service_links?user_id=eq.${encodeURIComponent(actor.id)}&select=provider,account_label`,
        {},
        actor
      );
      const out = {};
      for (const row of rows || []) {
        if (row?.provider) out[row.provider] = row.account_label || row.provider;
      }
      return out;
    } catch (error) {
      warnOnce('listServiceLinks', error);
      return {};
    }
  }

  return {
    getStatus,
    warmCache,
    getCachedEntry,
    upsertCacheEntry,
    recordTransfer,
    listTransfers,
    findTransfer,
    markRolledBack,
    loadQuotaStates,
    saveQuotaReset,
    saveCheckpoint,
    listCheckpoints,
    deleteCheckpoint,
    savePlaylist,
    listPlaylists,
    saveSortResult,
    getPreferences,
    savePreferences,
    saveServiceLink,
    listServiceLinks,
  };
}

module.exports = {
  createSupabaseStore,
  defaultStore: createSupabaseStore(),
};
