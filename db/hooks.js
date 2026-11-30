const { classifyTrack } = require('../smart-sorter');
const { defaultStore: supabase } = require('../supabase-store');
const { createLibraryStore } = require('./library-store');
const { checkpointStorageKey } = require('./keys');

function createLibraryHooks(store = createLibraryStore()) {
  function providerSlot(provider) {
    if (provider === 'youtube' || provider === 'google') return 'google';
    return provider === 'apple' ? 'apple' : 'spotify';
  }

  function labelRows(saved, tracks, engine) {
    const source = String(engine || '').includes('llm') || String(engine || '') === 'ai' ? 'ai' : 'rules';
    return (saved.tracks || []).map((row) => {
      const track = tracks[row.position] || {};
      const classified = classifyTrack(track);
      const hasExplicit = Boolean(track.artistCountry || track.sungLanguage || track.country || track.language || track.genre);
      return {
        libraryTrackId: row.id,
        artistCountry: track.artistCountry || track.country || classified.country || '',
        sungLanguage: track.sungLanguage || track.language || classified.language || '',
        genre: track.genre || classified.genre || '',
        emotion: track.emotion || classified.emotion || '',
        confidence: track.confidence || classified.confidence || 'low',
        source: track.labelSource || (hasExplicit ? 'rules' : source),
      };
    });
  }

  async function librarySaved(session, playlist) {
    if (!store.enabled() || !session?.user) return null;
    const saved = await store.saveTracks(session.user, playlist);
    if (!saved?.ok) return saved;
    const labels = labelRows(saved, playlist.tracks || [], 'rules');
    await store.saveLabels(session.user, saved.playlistId, labels);
    return saved;
  }

  async function afterSort(session, detail) {
    if (!store.enabled() || !session?.user) return null;
    let saved = null;
    if (Array.isArray(detail.tracks) && detail.tracks.length) {
      saved = await store.saveTracks(session.user, {
        id: detail.playlistId,
        source: detail.source,
        title: detail.title,
        tracks: detail.tracks,
      });
      if (saved?.ok) await store.saveLabels(session.user, saved.playlistId, labelRows(saved, detail.tracks, detail.engine));
    }
    if (Array.isArray(detail.items) && detail.items.length) {
      await store.savePlan(session.user, {
        kind: detail.kind || 'suggest',
        source: detail.source,
        playlistId: detail.playlistId,
        playlistTitle: detail.title,
        engine: detail.engine,
        summary: detail.summary,
        items: detail.items,
      });
    }
    return saved;
  }

  async function onPartial(session, payload) {
    await supabase.saveCheckpoint(session.id, payload, session.user);
    if (!store.enabled() || !session?.user) return null;
    const logical = payload.checkpointKey || `${payload.destination}:${payload.source}:${payload.playlistId}`;
    const checkpointKey = checkpointStorageKey(session, logical);
    const existing = (session.openMigrationJobs || []).find((job) => job.playlistId === payload.playlistId && job.destination === payload.destination && job.source === payload.source);
    const saved = await store.saveJob(session.user, {
      id: existing?.id,
      source: payload.source,
      destination: payload.destination,
      playlistId: payload.playlistId,
      playlistTitle: payload.title,
      status: 'paused',
      checkpointKey,
      state: {
        stoppedAtIndex: payload.stoppedAtIndex || 0,
        matched: payload.matched || 0,
        total: payload.totalSourceTracks || 0,
      },
    });
    if (saved?.ok) {
      session.openMigrationJobs = session.openMigrationJobs || [];
      const next = { id: saved.id, playlistId: payload.playlistId, destination: payload.destination, source: payload.source, status: 'paused' };
      session.openMigrationJobs = session.openMigrationJobs.filter((job) => job.id !== saved.id).concat(next);
    }
    return saved;
  }

  async function onMatchFinished(session, payload) {
    const logical = payload.checkpointKey || `${payload.destination}:${payload.source}:${payload.playlistId}`;
    session.checkpoints?.delete(logical);
    await supabase.deleteCheckpoint(logical, session.id, session.user);
    if (!store.enabled() || !session?.user) return null;
    const existing = (session.openMigrationJobs || []).find((job) => job.playlistId === payload.playlistId && job.destination === payload.destination && job.source === payload.source);
    if (!existing?.id) return null;
    return store.saveJob(session.user, {
      id: existing.id,
      source: payload.source,
      destination: payload.destination,
      playlistId: payload.playlistId,
      playlistTitle: payload.title,
      status: 'completed',
      state: { matched: payload.matched || 0, total: payload.totalSourceTracks || 0 },
    });
  }

  async function resumePoint(session, detail) {
    try {
      if (!store.enabled() || !session?.user || detail?.allowResume === false) return null;
      const open = await store.listOpenJobs(session.user);
      const job = (open.jobs || []).find((item) => item.playlistId === detail.playlistId && item.source === detail.source && item.destination === detail.destination && item.status === 'paused');
      if (!job) return null;
      const remote = await supabase.listCheckpoints(session.id, 20, session.user);
      const logical = `${detail.destination}:${detail.source}:${detail.playlistId}`;
      const checkpoint = (remote || []).find((item) => item.checkpointKey === logical || item.playlistId === detail.playlistId);
      const tracks = Array.isArray(checkpoint?.tracks) ? checkpoint.tracks : [];
      const stoppedAtIndex = Number(checkpoint?.stoppedAtIndex ?? job.state?.stoppedAtIndex ?? 0);
      if (!tracks.length || stoppedAtIndex < 1 || tracks.length < stoppedAtIndex) return null;
      session.openMigrationJobs = open.jobs;
      return { jobId: job.id, stoppedAtIndex, tracks: tracks.slice(0, stoppedAtIndex) };
    } catch {
      return null;
    }
  }

  async function noteTransfer(session, tx) {
    await supabase.recordTransfer(session.id, tx, session.user);
    if (!store.enabled() || !session?.user || !tx?.txId) return null;
    const open = session.openMigrationJobs || (await store.listOpenJobs(session.user)).jobs || [];
    const job = open.find((item) => item.destination === tx.destination && item.status !== 'completed');
    if (!job?.id) return null;
    return store.saveJob(session.user, {
      id: job.id,
      source: job.source,
      destination: tx.destination,
      playlistId: job.playlistId,
      playlistTitle: tx.playlistName || job.title,
      status: 'completed',
      transferTxId: tx.txId,
    });
  }

  async function keepRefreshToken(session, provider) {
    if (!store.enabled() || !session?.user) return null;
    const slot = providerSlot(provider);
    const token = session.tokens?.[slot];
    const secret = slot === 'apple' ? token?.userToken : token?.refreshToken;
    if (!secret) return null;
    return store.saveRefreshToken(session.user, slot === 'google' ? 'youtube' : provider, secret);
  }

  async function revoke(session, provider) {
    if (!store.enabled() || !session?.user) return null;
    return store.revokeRefreshToken(session.user, provider);
  }

  async function attach(session) {
    try {
      if (!store.enabled() || !session?.user) return;
      session.tokens = session.tokens || {};
      for (const provider of ['spotify', 'youtube', 'apple']) {
        const slot = providerSlot(provider);
        const current = session.tokens[slot];
        if (current?.refreshToken || (provider === 'apple' && current?.userToken)) continue;
        const loaded = await store.loadRefreshToken(session.user, provider);
        if (!loaded?.secret) continue;
        if (provider === 'apple') session.tokens.apple = { ...(current || {}), userToken: loaded.secret };
        else session.tokens[slot] = { ...(current || {}), refreshToken: loaded.secret, accessToken: current?.accessToken || '', expiresAt: current?.expiresAt || 0 };
      }
      if (!session.jobsHydrated) {
        session.jobsHydrated = true;
        const open = await store.listOpenJobs(session.user);
        if (open?.ok) session.openMigrationJobs = open.jobs;
      }
    } catch {
      /* a missing table must not block the page */
    }
  }

  return {
    store,
    mode: () => store.mode(),
    librarySaved,
    afterSort,
    onPartial,
    onMatchFinished,
    resumePoint,
    noteTransfer,
    keepRefreshToken,
    revoke,
    attach,
  };
}

const libraryHooks = createLibraryHooks();

module.exports = { createLibraryHooks, libraryHooks };
