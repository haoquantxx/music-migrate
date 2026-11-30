const crypto = require('node:crypto');
const { dataStoreMode } = require('./config');
const { actingUser } = require('./actor');
const { createRest, eqFilter } = require('./rest');
const { storagePlaylistId, trackKey, artistKey } = require('./keys');
const { parseKey, encryptString, decryptString } = require('./token-box');

const CHUNK = 200;
const LABEL_SOURCES = new Set(['rules', 'ai', 'user']);
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const JOB_STATUSES = new Set(['pending', 'running', 'paused', 'completed', 'failed', 'cancelled']);

function clip(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function confidenceOf(value) {
  const raw = String(value || '').trim().toLowerCase();
  return CONFIDENCE.has(raw) ? raw : 'low';
}

function labelSourceOf(value) {
  const raw = String(value || '').trim().toLowerCase();
  return LABEL_SOURCES.has(raw) ? raw : 'rules';
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function mergeLabel(label, override) {
  const base = {
    artist_country: label?.artist_country || '',
    sung_language: label?.sung_language || '',
    genre: label?.genre || '',
    emotion: label?.emotion || '',
    confidence: confidenceOf(label?.confidence),
    source: labelSourceOf(label?.source),
  };
  if (!override) return base;
  let used = false;
  for (const key of ['artist_country', 'sung_language', 'genre', 'emotion']) {
    if (override[key] != null && String(override[key]).trim() !== '') {
      base[key] = String(override[key]);
      used = true;
    }
  }
  if (used) base.source = 'user';
  return base;
}

function createLibraryStore(options = {}) {
  const client = options.rest ? { rest: options.rest, getConfig: options.getConfig } : createRest(options);
  let lastWarnAt = 0;

  function mode() {
    if (options.mode) return options.mode === 'supabase' ? 'supabase' : 'memory';
    return dataStoreMode();
  }

  function enabled() {
    if (mode() !== 'supabase') return false;
    if (typeof client.getConfig === 'function' && !client.getConfig().configured) return false;
    return true;
  }

  function warnOnce(label, error) {
    if (Date.now() - lastWarnAt > 30000) {
      lastWarnAt = Date.now();
      console.warn(`[library] ${label}:`, error?.message || error);
    }
  }

  function skip(reason) {
    return { ok: false, skipped: reason, mode: mode() };
  }

  function tokenKey() {
    return parseKey(options.encryptionKey !== undefined ? options.encryptionKey : process.env.TOKEN_ENCRYPTION_KEY);
  }

  async function saveTracks(user, playlist) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    if (!playlist?.id) return skip('playlist');
    const source = clip(playlist.source || 'file', 40) || 'file';
    const playlistId = storagePlaylistId(actor.id, source, playlist.id).slice(0, 200);
    const tracks = Array.isArray(playlist.tracks) ? playlist.tracks.slice(0, 2000) : [];
    try {
      await client.rest('user_playlists?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: playlistId,
          user_id: actor.id,
          source,
          title: clip(playlist.title || 'Playlist', 200) || 'Playlist',
          external_id: clip(playlist.externalId || playlist.id, 200),
          privacy: clip(playlist.privacy || '', 40),
          tracks,
          updated_at: new Date().toISOString(),
        }),
      }, actor);
      await client.rest(
        `library_tracks?${eqFilter('playlist_id', playlistId)}&${eqFilter('user_id', actor.id)}`,
        { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
        actor
      );
      const rows = tracks.map((track, index) => ({
        user_id: actor.id,
        playlist_id: playlistId,
        position: index,
        title: clip(track.title, 300) || 'Untitled',
        artist: clip(track.artist, 200),
        album: clip(track.album, 200),
        duration_ms: Number.isFinite(Number(track.durationMs)) ? Math.max(0, Math.round(Number(track.durationMs))) : null,
        isrc: clip(track.isrc, 32),
        source_id: clip(track.videoId || track.id || track.sourceId || '', 200),
        source_uri: clip(track.uri || track.sourceUri || '', 300),
        unavailable: Boolean(track.unavailable || track.greyedOut),
        updated_at: new Date().toISOString(),
      })).filter((row) => row.title);
      const saved = [];
      for (const part of chunk(rows, CHUNK)) {
        const inserted = await client.rest('library_tracks', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(part),
        }, actor);
        if (Array.isArray(inserted)) saved.push(...inserted);
      }
      return {
        ok: true,
        playlistId,
        tracks: saved.map((row) => ({
          id: row.id,
          position: row.position,
          sourceId: row.source_id,
          trackKey: trackKey({ sourceId: row.source_id, isrc: row.isrc, title: row.title, artist: row.artist }),
        })),
      };
    } catch (error) {
      warnOnce('saveTracks', error);
      return { ok: false, error: error.message };
    }
  }

  async function saveLabels(user, playlistId, labels) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    const rows = (Array.isArray(labels) ? labels : []).filter((row) => row?.libraryTrackId).map((row) => ({
      user_id: actor.id,
      library_track_id: row.libraryTrackId,
      artist_country: clip(row.artistCountry ?? row.artist_country, 80),
      sung_language: clip(row.sungLanguage ?? row.sung_language, 60),
      genre: clip(row.genre, 80),
      emotion: clip(row.emotion, 60),
      confidence: confidenceOf(row.confidence),
      source: labelSourceOf(row.source),
      updated_at: new Date().toISOString(),
    }));
    if (!rows.length) return { ok: true, count: 0 };
    try {
      for (const part of chunk(rows, CHUNK)) {
        await client.rest('track_labels?on_conflict=library_track_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(part),
        }, actor);
      }
      return { ok: true, count: rows.length, playlistId };
    } catch (error) {
      warnOnce('saveLabels', error);
      return { ok: false, error: error.message };
    }
  }

  async function saveOverride(user, playlistId, track, fields) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor || !playlistId) return skip('guest');
    const key = trackKey(track);
    try {
      await client.rest('track_label_overrides?on_conflict=user_id,playlist_id,track_key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: actor.id,
          playlist_id: playlistId,
          track_key: key,
          artist_country: fields?.artistCountry ?? fields?.artist_country ?? null,
          sung_language: fields?.sungLanguage ?? fields?.sung_language ?? null,
          genre: fields?.genre ?? null,
          emotion: fields?.emotion ?? null,
          updated_at: new Date().toISOString(),
        }),
      }, actor);
      return { ok: true, trackKey: key };
    } catch (error) {
      warnOnce('saveOverride', error);
      return { ok: false, error: error.message };
    }
  }

  async function effectiveLabels(user, playlistId) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor || !playlistId) return skip('guest');
    try {
      const tracks = await client.rest(
        `library_tracks?${eqFilter('user_id', actor.id)}&${eqFilter('playlist_id', playlistId)}&select=id,position,title,artist,source_id,isrc&order=position.asc`,
        {},
        actor
      );
      const ids = (tracks || []).map((row) => row.id).filter((id) => Number.isInteger(Number(id)));
      const [labels, overrides] = await Promise.all([
        ids.length
          ? client.rest(
            `track_labels?${eqFilter('user_id', actor.id)}&library_track_id=in.(${ids.join(',')})&select=library_track_id,artist_country,sung_language,genre,emotion,confidence,source`,
            {},
            actor
          )
          : [],
        client.rest(
          `track_label_overrides?${eqFilter('user_id', actor.id)}&${eqFilter('playlist_id', playlistId)}&select=track_key,artist_country,sung_language,genre,emotion`,
          {},
          actor
        ),
      ]);
      const labelByTrack = new Map((labels || []).map((row) => [row.library_track_id, row]));
      const overrideByKey = new Map((overrides || []).map((row) => [row.track_key, row]));
      return {
        ok: true,
        tracks: (tracks || []).map((row) => {
          const key = trackKey({ sourceId: row.source_id, isrc: row.isrc, title: row.title, artist: row.artist });
          return {
            id: row.id,
            position: row.position,
            title: row.title,
            artist: row.artist,
            trackKey: key,
            label: mergeLabel(labelByTrack.get(row.id), overrideByKey.get(key)),
          };
        }),
      };
    } catch (error) {
      warnOnce('effectiveLabels', error);
      return { ok: false, error: error.message };
    }
  }

  async function savePlan(user, plan) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    const kind = ['audit', 'suggest', 'apply'].includes(plan?.kind) ? plan.kind : 'suggest';
    const id = clip(plan?.id, 80) || crypto.randomBytes(9).toString('base64url');
    try {
      const inserted = await client.rest('sort_results', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          id,
          user_id: actor.id,
          source: clip(plan?.source, 40),
          playlist_id: plan?.playlistId ? clip(plan.playlistId, 200) : null,
          playlist_title: clip(plan?.playlistTitle || plan?.title, 200),
          kind,
          payload: {
            summary: clip(plan?.summary, 500),
            engine: clip(plan?.engine, 40),
            names: (plan?.items || []).map((item) => item.name).filter(Boolean).slice(0, 24),
          },
        }),
      }, actor);
      const sortId = inserted?.[0]?.id || id;
      const items = (Array.isArray(plan?.items) ? plan.items : []).slice(0, 24).map((item, index) => ({
        user_id: actor.id,
        sort_result_id: sortId,
        position: index,
        name: clip(item.name, 120) || `Playlist ${index + 1}`,
        category: clip(item.category, 80),
        track_source_ids: (Array.isArray(item.trackIds) ? item.trackIds : []).map((value) => clip(value, 200)).filter(Boolean).slice(0, 2000),
      }));
      if (items.length) {
        await client.rest('sort_plan_items', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(items),
        }, actor);
      }
      return { ok: true, id: sortId, count: items.length };
    } catch (error) {
      warnOnce('savePlan', error);
      return { ok: false, error: error.message };
    }
  }

  async function listPlans(user, playlistId, limit = 20) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    try {
      const filter = playlistId ? `&${eqFilter('playlist_id', playlistId)}` : '';
      const plans = await client.rest(
        `sort_results?${eqFilter('user_id', actor.id)}${filter}&order=created_at.desc&limit=${Number(limit) || 20}`,
        {},
        actor
      );
      const planRows = plans || [];
      const idList = planRows.map((plan) => `"${String(plan.id).replace(/"/g, '""')}"`).join(',');
      const itemRows = idList
        ? await client.rest(
          `sort_plan_items?${eqFilter('user_id', actor.id)}&sort_result_id=in.(${idList})&order=position.asc`,
          {},
          actor
        )
        : [];
      const itemsByPlan = new Map();
      for (const item of itemRows || []) {
        const list = itemsByPlan.get(item.sort_result_id) || [];
        list.push({
          name: item.name,
          category: item.category,
          trackIds: item.track_source_ids || [],
        });
        itemsByPlan.set(item.sort_result_id, list);
      }
      return {
        ok: true,
        plans: planRows.map((plan) => ({
          id: plan.id,
          kind: plan.kind,
          source: plan.source,
          playlistId: plan.playlist_id,
          title: plan.playlist_title,
          payload: plan.payload || {},
          items: itemsByPlan.get(plan.id) || [],
        })),
      };
    } catch (error) {
      warnOnce('listPlans', error);
      return { ok: false, error: error.message };
    }
  }

  async function saveJob(user, job) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    const status = JOB_STATUSES.has(job?.status) ? job.status : 'pending';
    const row = {
      user_id: actor.id,
      source: clip(job?.source, 40) || 'youtube',
      destination: clip(job?.destination, 40) || 'spotify',
      playlist_id: clip(job?.playlistId, 200),
      playlist_title: clip(job?.playlistTitle || job?.title, 200),
      status,
      checkpoint_key: job?.checkpointKey || null,
      transfer_tx_id: job?.transferTxId || null,
      state: job?.state && typeof job.state === 'object' ? job.state : {},
      error: clip(job?.error, 300),
      updated_at: new Date().toISOString(),
    };
    try {
      if (job?.id) {
        const updated = await client.rest(
          `migration_jobs?${eqFilter('id', job.id)}&${eqFilter('user_id', actor.id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify(row),
          },
          actor
        );
        return { ok: true, id: updated?.[0]?.id || job.id, status };
      }
      const inserted = await client.rest('migration_jobs', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(row),
      }, actor);
      return { ok: true, id: inserted?.[0]?.id || null, status };
    } catch (error) {
      warnOnce('saveJob', error);
      return { ok: false, error: error.message };
    }
  }

  async function listOpenJobs(user, limit = 20) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    try {
      const rows = await client.rest(
        `migration_jobs?${eqFilter('user_id', actor.id)}&status=in.(pending,running,paused)&order=updated_at.desc&limit=${Number(limit) || 20}`,
        {},
        actor
      );
      return {
        ok: true,
        jobs: (rows || []).map((row) => ({
          id: row.id,
          source: row.source,
          destination: row.destination,
          playlistId: row.playlist_id,
          title: row.playlist_title,
          status: row.status,
          checkpointKey: row.checkpoint_key,
          transferTxId: row.transfer_tx_id,
          state: row.state || {},
        })),
      };
    } catch (error) {
      warnOnce('listOpenJobs', error);
      return { ok: false, error: error.message };
    }
  }

  async function rememberArtist(artistName, country) {
    if (!enabled()) return skip('memory');
    const key = artistKey(artistName);
    if (!key || !country) return skip('artist');
    try {
      await client.rest('artist_metadata?on_conflict=artist_key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          artist_key: key,
          artist_name: clip(artistName, 200),
          country: clip(country, 80),
          updated_at: new Date().toISOString(),
        }),
      }, null);
      return { ok: true, artistKey: key };
    } catch (error) {
      warnOnce('rememberArtist', error);
      return { ok: false, error: error.message };
    }
  }

  async function lookupArtist(artistName) {
    if (!enabled()) return skip('memory');
    const key = artistKey(artistName);
    if (!key) return { ok: true, country: '' };
    try {
      const rows = await client.rest(
        `artist_metadata?${eqFilter('artist_key', key)}&select=country&limit=1`,
        {},
        null
      );
      return { ok: true, artistKey: key, country: rows?.[0]?.country || '' };
    } catch (error) {
      warnOnce('lookupArtist', error);
      return { ok: false, error: error.message };
    }
  }

  async function saveRefreshToken(user, provider, secret) {
    const actor = actingUser(user);
    const key = tokenKey();
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    if (!key) return skip('no-encryption-key');
    const name = provider === 'google' ? 'youtube' : provider;
    if (!['spotify', 'youtube', 'apple'].includes(name) || !secret) return skip('provider');
    try {
      const ciphertext = encryptString(secret, key);
      await client.rest('oauth_token_vault?on_conflict=user_id,provider', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: actor.id,
          provider: name,
          ciphertext,
          key_version: 1,
          updated_at: new Date().toISOString(),
        }),
      }, null);
      return { ok: true, provider: name };
    } catch (error) {
      warnOnce('saveRefreshToken', error);
      return { ok: false, error: error.message };
    }
  }

  async function loadRefreshToken(user, provider) {
    const actor = actingUser(user);
    const key = tokenKey();
    if (!enabled()) return skip('memory');
    if (!actor || !key) return skip(actor ? 'no-encryption-key' : 'guest');
    const name = provider === 'google' ? 'youtube' : provider;
    try {
      const rows = await client.rest(
        `oauth_token_vault?${eqFilter('user_id', actor.id)}&${eqFilter('provider', name)}&select=ciphertext&limit=1`,
        {},
        null
      );
      if (!rows?.[0]?.ciphertext) return { ok: true, secret: null };
      return { ok: true, secret: decryptString(rows[0].ciphertext, key) };
    } catch (error) {
      warnOnce('loadRefreshToken', error);
      return { ok: false, error: error.message };
    }
  }

  async function revokeRefreshToken(user, provider) {
    const actor = actingUser(user);
    if (!enabled()) return skip('memory');
    if (!actor) return skip('guest');
    const name = provider === 'google' ? 'youtube' : provider;
    try {
      await client.rest(
        `oauth_token_vault?${eqFilter('user_id', actor.id)}&${eqFilter('provider', name)}`,
        { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
        null
      );
      return { ok: true, provider: name };
    } catch (error) {
      warnOnce('revokeRefreshToken', error);
      return { ok: false, error: error.message };
    }
  }

  return {
    mode,
    enabled,
    saveTracks,
    saveLabels,
    saveOverride,
    effectiveLabels,
    savePlan,
    listPlans,
    saveJob,
    listOpenJobs,
    rememberArtist,
    lookupArtist,
    saveRefreshToken,
    loadRefreshToken,
    revokeRefreshToken,
    mergeLabel,
  };
}

module.exports = { createLibraryStore, mergeLabel, confidenceOf, labelSourceOf };
