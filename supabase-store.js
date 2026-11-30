const crypto = require('node:crypto');

function hashSessionId(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId || '')).digest('hex').slice(0, 32);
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
    const baseUrl = String(rawUrl || '').trim().replace(/\/+$/, '');
    const key = String(rawKey || '').trim();
    return { baseUrl, key, configured: Boolean(baseUrl && key) };
  }

  function warnOnce(label, error) {
    if (Date.now() - lastWarnAt > 30000) {
      lastWarnAt = Date.now();
      console.warn(`[supabase] ${label}:`, error?.message || error);
    }
  }

  async function rest(pathname, fetchOpts = {}) {
    const { baseUrl, key, configured } = getConfig();
    if (!configured) return null;
    const url = `${baseUrl}/rest/v1/${pathname.replace(/^\/+/, '')}`;
    const isJwtKey = key.split('.').length === 3;
    const response = await fetch(url, {
      ...fetchOpts,
      signal: AbortSignal.timeout(6000),
      headers: {
        apikey: key,
        ...(isJwtKey ? { Authorization: `Bearer ${key}` } : {}),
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

  async function recordTransfer(sessionId, tx) {
    if (!getConfig().configured || !sessionId || !tx?.txId) return false;
    try {
      await rest('transfer_history?on_conflict=tx_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          tx_id: tx.txId,
          session_id: hashSessionId(sessionId),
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
      });
      return true;
    } catch (error) {
      warnOnce('recordTransfer', error);
      return false;
    }
  }

  async function listTransfers(sessionId, limit = 100) {
    if (!getConfig().configured || !sessionId) return null;
    try {
      const sid = hashSessionId(sessionId);
      const rows = await rest(
        `transfer_history?session_id=eq.${encodeURIComponent(sid)}&order=created_at.desc&limit=${Number(limit) || 100}`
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

  async function findTransfer(txId, sessionId) {
    if (!getConfig().configured || !txId || !sessionId) return null;
    try {
      const sid = hashSessionId(sessionId);
      const rows = await rest(
        `transfer_history?tx_id=eq.${encodeURIComponent(txId)}&session_id=eq.${encodeURIComponent(sid)}&limit=1`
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

  async function markRolledBack(txId, sessionId) {
    if (!getConfig().configured || !txId || !sessionId) return false;
    try {
      const sid = hashSessionId(sessionId);
      await rest(
        `transfer_history?tx_id=eq.${encodeURIComponent(txId)}&session_id=eq.${encodeURIComponent(sid)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ rolled_back: true }),
        }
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
      let rows = null;
      try {
        rows = await rest('spotify_quota_states?select=client_id,quota_reset_at,calls_used,learned_budget');
      } catch (error) {
        rows = await rest(`spotify_quota_states?quota_reset_at=gt.${Date.now()}&select=client_id,quota_reset_at`);
        if (!rows) throw error;
      }
      if (!Array.isArray(rows)) return 0;
      let count = 0;
      for (const row of rows) {
        const key = row.client_id || '__default__';
        const prev = quotaMap.get(key) || { retryAt: 0, quotaResetAt: 0, callsUsed: 0, learnedBudget: null };
        prev.quotaResetAt = Math.max(prev.quotaResetAt || 0, Number(row.quota_reset_at) || 0);
        prev.callsUsed = Math.max(prev.callsUsed || 0, Number(row.calls_used) || 0);
        if (row.learned_budget) {
          const learned = Number(row.learned_budget);
          prev.learnedBudget = prev.learnedBudget ? Math.min(prev.learnedBudget, learned) : learned;
        }
        quotaMap.set(key, prev);
        count += 1;
      }
      return count;
    } catch (error) {
      warnOnce('loadQuotaStates', error);
      return 0;
    }
  }

  async function saveQuotaReset(clientId, quotaResetAt, extra = {}) {
    if (!getConfig().configured) return false;
    const key = clientId || '__default__';
    const legacy = {
      client_id: key,
      quota_reset_at: Number(quotaResetAt) || 0,
      updated_at: new Date().toISOString(),
    };
    const full = {
      ...legacy,
      calls_used: Number(extra.callsUsed) || 0,
      learned_budget: extra.learnedBudget || null,
    };
    try {
      await rest('spotify_quota_states?on_conflict=client_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(full),
      });
      return true;
    } catch (error) {
      try {
        await rest('spotify_quota_states?on_conflict=client_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(legacy),
        });
        return true;
      } catch (fallbackError) {
        warnOnce('saveQuotaReset', fallbackError);
        return false;
      }
    }
  }

  async function saveCheckpoint(sessionId, checkpoint) {
    if (!getConfig().configured || !sessionId || !checkpoint?.playlistId) return false;
    const sid = hashSessionId(sessionId);
    const rawKey = checkpoint.checkpointKey || `${checkpoint.destination}:${checkpoint.source}:${checkpoint.playlistId}`;
    const ckKey = rawKey.startsWith(`${sid}:`) ? rawKey : `${sid}:${rawKey}`;
    const row = {
      checkpoint_key: ckKey,
      session_id: sid,
      source: checkpoint.source,
      playlist_id: checkpoint.playlistId,
      playlist_title: checkpoint.title || '',
      destination: checkpoint.destination,
      matched_tracks: checkpoint.tracks || [],
      total_tracks: checkpoint.totalSourceTracks || 0,
      stopped_at: checkpoint.stoppedAtIndex || 0,
      updated_at: new Date().toISOString(),
    };
    const writeRow = async (body) => rest('migration_checkpoints?on_conflict=checkpoint_key', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(body),
    });
    try {
      await writeRow({
        ...row,
        status: checkpoint.status || (checkpoint.partial ? 'paused' : 'completed'),
        paused_until: checkpoint.pausedUntilMs || null,
      });
      return true;
    } catch (error) {
      try {
        await writeRow(row);
        return true;
      } catch (fallbackError) {
        warnOnce('saveCheckpoint', fallbackError || error);
        return false;
      }
    }
  }

  async function listCheckpoints(sessionId, limit = 20) {
    if (!getConfig().configured || !sessionId) return null;
    try {
      const sid = hashSessionId(sessionId);
      const rows = await rest(
        `migration_checkpoints?session_id=eq.${encodeURIComponent(sid)}&order=updated_at.desc&limit=${Number(limit) || 20}`
      );
      if (!Array.isArray(rows)) return null;
      return rows.map((r) => ({
        checkpointKey: String(r.checkpoint_key || '').startsWith(`${sid}:`)
          ? String(r.checkpoint_key).slice(sid.length + 1)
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

  async function deleteCheckpoint(checkpointKey, sessionId) {
    if (!getConfig().configured || !checkpointKey || !sessionId) return false;
    try {
      const sid = hashSessionId(sessionId);
      const fullKey = String(checkpointKey).startsWith(`${sid}:`) ? checkpointKey : `${sid}:${checkpointKey}`;
      await rest(
        `migration_checkpoints?checkpoint_key=eq.${encodeURIComponent(fullKey)}&session_id=eq.${encodeURIComponent(sid)}`,
        {
          method: 'DELETE',
          headers: { Prefer: 'return=minimal' },
        }
      );
      return true;
    } catch (error) {
      warnOnce('deleteCheckpoint', error);
      return false;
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
  };
}

module.exports = {
  createSupabaseStore,
  defaultStore: createSupabaseStore(),
};
