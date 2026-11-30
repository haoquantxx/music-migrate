const { parseCsvRows } = require('../catalog-utils');

function columnIndex(header, names) {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return header.findIndex((cell) => wanted.has(String(cell || '').trim().toLowerCase()));
}

function unavailableFrom(value) {
  const raw = String(value || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'y' || raw === 'unavailable' || raw === 'greyed' || raw === 'grayed';
}

function trackFromRecord(record, index) {
  const title = String(record.title || '').trim();
  if (!title) return null;
  const durationMs = Number(record.durationMs);
  return {
    position: index,
    title: title.slice(0, 300),
    artist: String(record.artist || '').trim().slice(0, 200),
    album: String(record.album || '').trim().slice(0, 200),
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    isrc: String(record.isrc || '').trim(),
    videoId: String(record.sourceId || record.videoId || '').trim(),
    uri: String(record.uri || '').trim(),
    unavailable: Boolean(record.unavailable),
    artistCountry: String(record.artistCountry || '').trim(),
    sungLanguage: String(record.sungLanguage || '').trim(),
    genre: String(record.genre || '').trim(),
    emotion: String(record.emotion || '').trim(),
    confidence: String(record.confidence || '').trim(),
    labelSource: String(record.labelSource || 'rules').trim() || 'rules',
  };
}

function playlistsFromCsv(name, content) {
  const rows = parseCsvRows(String(content || '').replace(/^\uFEFF/, ''), ',');
  if (rows.length < 2) return [];
  const header = rows[0];
  const titleIdx = columnIndex(header, ['title', 'song title', 'track', 'track name', 'song', 'song name', 'name']);
  if (titleIdx < 0) return [];
  const artistIdx = columnIndex(header, ['artists', 'artist', 'artist name', 'artist name(s)', 'singer']);
  const albumIdx = columnIndex(header, ['album', 'album name', 'album title']);
  const durMsIdx = columnIndex(header, ['duration_ms', 'duration (ms)', 'durationms', 'duration ms']);
  const isrcIdx = columnIndex(header, ['isrc']);
  const idIdx = columnIndex(header, ['videoid', 'video id', 'source id', 'id']);
  const uriIdx = columnIndex(header, ['spotify uri', 'track uri', 'uri', 'url']);
  const playlistIdx = columnIndex(header, ['playlist', 'playlists', 'playlist name']);
  const countryIdx = columnIndex(header, ['artist country', 'artist_country', 'country']);
  const languageIdx = columnIndex(header, ['sung language', 'sung_language', 'vocal language', 'language']);
  const genreIdx = columnIndex(header, ['genre']);
  const emotionIdx = columnIndex(header, ['emotion', 'mood']);
  const confidenceIdx = columnIndex(header, ['confidence']);
  const greyIdx = columnIndex(header, ['unavailable', 'greyed', 'greyed out', 'grayed out']);
  const grouped = new Map();
  const fallback = String(name || 'Imported playlist').replace(/\.(csv|txt)$/i, '').replace(/_/g, ' ');
  for (let i = 1; i < rows.length; i += 1) {
    const cols = rows[i];
    const title = (cols[titleIdx] || '').trim();
    if (!title) continue;
    const playlistNames = playlistIdx >= 0
      ? (cols[playlistIdx] || '').split(',').map((part) => part.trim()).filter(Boolean)
      : [fallback];
    const targets = (playlistNames.length ? playlistNames : [fallback]).filter((playlist) => {
      const low = playlist.toLowerCase();
      return low !== 'unassigned' && !low.startsWith('duplicate');
    });
    if (!targets.length) continue;
    const record = trackFromRecord({
      title,
      artist: artistIdx >= 0 ? cols[artistIdx] : '',
      album: albumIdx >= 0 ? cols[albumIdx] : '',
      durationMs: durMsIdx >= 0 ? cols[durMsIdx] : '',
      isrc: isrcIdx >= 0 ? cols[isrcIdx] : '',
      sourceId: idIdx >= 0 ? cols[idIdx] : '',
      uri: uriIdx >= 0 ? cols[uriIdx] : '',
      artistCountry: countryIdx >= 0 ? cols[countryIdx] : '',
      sungLanguage: languageIdx >= 0 ? cols[languageIdx] : '',
      genre: genreIdx >= 0 ? cols[genreIdx] : '',
      emotion: emotionIdx >= 0 ? cols[emotionIdx] : '',
      confidence: confidenceIdx >= 0 ? cols[confidenceIdx] : '',
      unavailable: greyIdx >= 0 ? unavailableFrom(cols[greyIdx]) : false,
      labelSource: 'rules',
    }, 0);
    if (!record) continue;
    for (const playlist of targets) {
      if (!grouped.has(playlist)) grouped.set(playlist, []);
      const list = grouped.get(playlist);
      list.push({ ...record, position: list.length });
    }
  }
  return [...grouped.entries()].map(([title, tracks]) => ({ title, source: 'file', tracks }));
}

function playlistsFromJson(name, parsed) {
  if (parsed && Array.isArray(parsed.playlists) && !Array.isArray(parsed.tracks)) return [];
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tracks) ? parsed.tracks : [];
  const title = (!Array.isArray(parsed) && (parsed?.playlistName || parsed?.title))
    || String(name || 'Imported playlist').replace(/\.(json)$/i, '').replace(/_/g, ' ');
  const tracks = list.map((item, index) => trackFromRecord({
    title: item.title || item.name || item.trackName,
    artist: Array.isArray(item.artists) ? item.artists.join(', ') : item.artists || item.artist || item.artistName,
    album: item.album || item.albumName,
    durationMs: item.durationMs ?? item.duration_ms,
    isrc: item.isrc,
    sourceId: item.videoId || item.id || item.origVideoId,
    uri: item.uri || item.spotifyUri || item.url,
    artistCountry: item.artistCountry || item.artist_country || item.country,
    sungLanguage: item.sungLanguage || item.sung_language || item.language,
    genre: item.genre,
    emotion: item.emotion || item.mood,
    confidence: item.confidence,
    unavailable: item.unavailable || item.greyedOut || item.greyed,
    labelSource: item.labelSource || 'rules',
  }, index)).filter(Boolean);
  return tracks.length ? [{ title, source: 'file', tracks }] : [];
}

function plansFromJson(parsed) {
  const groups = Array.isArray(parsed?.playlists) ? parsed.playlists : Array.isArray(parsed?.groups) ? parsed.groups : [];
  if (!groups.length || groups.some((group) => Array.isArray(group?.tracks) && group.tracks[0]?.title && !group.trackIds && !group.videoIds)) {
    if (!parsed?.playlistName && Array.isArray(parsed?.playlists) && parsed.playlists.every((group) => group?.name && (group.trackIds || group.videoIds || group.ids))) {
      /* plan shape */
    } else if (!Array.isArray(parsed?.playlists) || parsed.playlists.some((group) => group?.title && Array.isArray(group?.tracks))) {
      return [];
    }
  }
  const items = groups.map((group) => ({
    name: group.name || group.title || '',
    category: group.category || '',
    trackIds: group.trackIds || group.videoIds || group.ids || (Array.isArray(group.tracks) ? group.tracks.map((track) => track.videoId || track.id).filter(Boolean) : []),
  })).filter((item) => item.name && item.trackIds.length);
  return items.length ? [{ title: parsed?.title || parsed?.playlistName || 'Sorter plan', items }] : [];
}

function playlistsFromSorterFiles(files = []) {
  const playlists = [];
  const plans = [];
  for (const file of files) {
    const name = String(file?.name || '');
    const content = String(file?.content || '');
    if (!content.trim()) continue;
    const lower = name.toLowerCase();
    const looksJson = lower.endsWith('.json') || content.trim().startsWith('{') || content.trim().startsWith('[');
    if (looksJson) {
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        continue;
      }
      if (lower.includes('sync_plan') || lower.includes('plan')) {
        plans.push(...plansFromJson(parsed));
        if (lower.includes('sync_plan')) continue;
      }
      const foundPlans = plansFromJson(parsed);
      const foundPlaylists = playlistsFromJson(name, parsed);
      if (lower.includes('sync_plan')) {
        plans.push(...foundPlans);
      } else {
        playlists.push(...foundPlaylists);
        if (!foundPlaylists.length) plans.push(...foundPlans);
      }
      continue;
    }
    playlists.push(...playlistsFromCsv(name, content));
  }
  return { playlists, plans };
}

module.exports = { playlistsFromSorterFiles, playlistsFromCsv, unavailableFrom };
