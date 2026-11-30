const _VIDEO_TAG_RE =
  /(?:\s*[\(\[](?:official(?:\s+(?:music\s+)?video|\s+audio|\s+lyric\s+video|\s+mv)?|lyrics?(?:\s+video)?|audio|mv|pv|live(?:\s+at[^)\]]*)?|hd|4k|hq|topic|explicit|clean|remaster(?:ed)?(?:\s+\d{4})?)[\)\]]|\s*【[^】]*】)/gi;
const _FEAT_TAG_RE = /\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+[^)\]]+[\)\]]/gi;

function extractSpotifyUri(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const uriMatch = s.match(/spotify:track:([A-Za-z0-9]{10,40})/);
  if (uriMatch) return `spotify:track:${uriMatch[1]}`;
  const urlMatch = s.match(/open\.spotify\.com\/track\/([A-Za-z0-9]{10,40})/i);
  if (urlMatch) return `spotify:track:${urlMatch[1]}`;
  return '';
}

function extractAppleUri(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const uriMatch = s.match(/apple:song:([A-Za-z0-9.-]+)/);
  if (uriMatch) return `apple:song:${uriMatch[1]}`;
  return '';
}

function parseDurationMs(value, assumeMs = false) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value <= 0) return null;
    if (assumeMs) return Math.round(value);
    return Math.round(value >= 1000 ? value : value * 1000);
  }
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?\s*ms$/i.test(s)) return Math.round(Number(s.replace(/ms$/i, '')));
  if (/^\d+(?:\.\d+)?\s*s$/i.test(s)) return Math.round(Number(s.replace(/s$/i, '')) * 1000);
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (n <= 0) return null;
    if (assumeMs) return n;
    return n >= 10000 ? n : n * 1000;
  }
  const parts = s.split(':');
  if ((parts.length === 2 || parts.length === 3) && parts.every((p) => /^\d+$/.test(p))) {
    const nums = parts.map(Number);
    const sec = parts.length === 2 ? nums[0] * 60 + nums[1] : nums[0] * 3600 + nums[1] * 60 + nums[2];
    return sec > 0 ? sec * 1000 : null;
  }
  return null;
}

function formatDuration(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  const totalSec = Math.round(num / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function normalizeIsrc(value) {
  const cleaned = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(cleaned) ? cleaned : '';
}

function cleanSearchInputs(source = {}) {
  let title = String(source.title || '')
    .replace(_VIDEO_TAG_RE, ' ')
    .replace(_FEAT_TAG_RE, ' ')
    .replace(/\s+[|｜]\s+(?:official|mv|lyrics|4k|hd|full).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  let artist = String(source.artist || '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/(?:\s|-)*vevo$/i, '')
    .trim();
  if (/^(?:various artists|unknown artist|youtube track|source track)$/i.test(artist)) artist = '';
  if (!artist && /\s+-\s+/.test(title)) {
    const idx = title.indexOf(' - ');
    const left = title.slice(0, idx).trim();
    const right = title.slice(idx + 3).trim();
    if (left && right) {
      artist = left;
      title = right;
    }
  }
  return {
    title: title || String(source.title || '').trim(),
    artist,
    isrc: normalizeIsrc(source.isrc),
    durationMs: parseDurationMs(source.durationMs ?? source.duration),
    uri: extractSpotifyUri(source.uri || source.videoId || source.id) || extractAppleUri(source.uri || source.videoId || source.id),
  };
}

function normalize(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/(?:\s|-)*vevo$/i, '')
    .replace(_VIDEO_TAG_RE, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function textSimilarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const a = Array.from(left);
  const b = Array.from(right);
  if (!a.length || !b.length) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  const edit = 1 - previous[b.length] / Math.max(a.length, b.length);
  const aTokens = new Set(left.split(' ').filter(Boolean));
  const bTokens = new Set(right.split(' ').filter(Boolean));
  const overlap =
    aTokens.size && bTokens.size
      ? (2 * [...aTokens].filter((token) => bTokens.has(token)).length) / (aTokens.size + bTokens.size)
      : 0;
  return Math.max(edit, overlap);
}

function artistSimilarity(sourceArtist, targetArtists) {
  const source = normalize(sourceArtist);
  if (!source) return 0;
  const artists = String(targetArtists || '')
    .split(/[,;&]/)
    .map(normalize)
    .filter(Boolean);
  if (!artists.length) return 0;
  if (artists.some((artist) => artist === source || artist.includes(source) || source.includes(artist))) {
    return 1;
  }
  return Math.max(0, ...artists.map((artist) => textSimilarity(source, artist)));
}

const AUTO_MATCH_MIN_SCORE = 82;

function scoreCandidate(source, candidate) {
  const srcIsrc = normalizeIsrc(source.isrc);
  const candIsrc = normalizeIsrc(candidate.isrc);
  const srcDurMs = parseDurationMs(source.durationMs ?? source.duration);
  const candDurMs = parseDurationMs(candidate.durationMs ?? candidate.duration);
  const durationDiffMs = srcDurMs && candDurMs ? Math.abs(srcDurMs - candDurMs) : null;

  if (srcIsrc && candIsrc && srcIsrc === candIsrc) {
    return {
      score: 100,
      titleScore: 1,
      artistScore: 1,
      isrcMatch: true,
      durationDiffMs,
      matchQuality: 'exact',
    };
  }

  const normSrcTitle = normalize(source.title);
  const normCandTitle = normalize(candidate.title);
  const titleSim = textSimilarity(normSrcTitle, normCandTitle);
  const cleanedSrc = cleanSearchInputs(source);
  const srcArtist = cleanedSrc.artist;
  const artistSim = srcArtist && normalize(candidate.artist) ? artistSimilarity(srcArtist, candidate.artist) : 0;

  let base = srcArtist && normalize(candidate.artist) ? titleSim * 0.76 + artistSim * 0.24 : titleSim;
  let points = Math.round(base * 100);

  if (durationDiffMs !== null) {
    if (durationDiffMs <= 5000) points += 7;
    else if (durationDiffMs <= 15000) points += 3;
    else if (durationDiffMs > 90000) points -= 30;
    else if (durationDiffMs > 45000) points -= 18;
  }

  points = Math.max(0, Math.min(100, points));
  const exact =
    titleSim === 1 &&
    (!srcArtist || artistSim === 1) &&
    (durationDiffMs === null || durationDiffMs <= 5000);
  if (exact) points = 100;

  const matchQuality = exact
    ? 'exact'
    : points >= AUTO_MATCH_MIN_SCORE
      ? 'confident'
      : points >= 60
        ? 'uncertain'
        : 'missing';

  return {
    score: points,
    titleScore: Number(titleSim.toFixed(3)),
    artistScore: Number(artistSim.toFixed(3)),
    isrcMatch: false,
    durationDiffMs,
    matchQuality,
  };
}

function score(source, candidate) {
  return scoreCandidate(source, candidate).score;
}

function parseCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      row.push(cell);
      cell = '';
    } else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    if (row.some((v) => v !== '')) rows.push(row);
  }
  return rows;
}

function normalizeNeutralTrack(raw = {}, index = 0) {
  const hasExplicitMs = raw.durationMs !== null && raw.durationMs !== undefined && raw.durationMs !== '';
  const durationMs = hasExplicitMs
    ? parseDurationMs(raw.durationMs, Boolean(raw.assumeDurationMs))
    : parseDurationMs(raw.duration_ms, true) ?? parseDurationMs(raw.duration, false);
  const title = String(raw.title || '').trim().slice(0, 300);
  const artist = String(raw.artist || '').trim().slice(0, 200);
  const uri = extractSpotifyUri(raw.uri || raw.videoId || raw.id) || extractAppleUri(raw.uri || raw.videoId || raw.id);
  const vid = String(raw.videoId || raw.id || uri || `file_${index + 1}`).trim().slice(0, 120);
  return {
    id: vid,
    videoId: vid,
    uri,
    title,
    artist,
    album: String(raw.album || '').trim().slice(0, 200),
    duration: String(raw.durationStr || formatDuration(durationMs)).trim(),
    durationMs,
    isrc: normalizeIsrc(raw.isrc),
    genre: String(raw.genre || '').trim().slice(0, 80),
    emotion: String(raw.emotion || '').trim().slice(0, 60),
    language: String(raw.language || '').trim().slice(0, 60),
    country: String(raw.country || '').trim().slice(0, 80),
    position: index,
  };
}

function stemName(filename) {
  return String(filename || 'Imported playlist')
    .replace(/^.*[/\\]/, '')
    .replace(/\.(csv|json|txt|tsv)$/i, '')
    .replace(/_playlist$/i, '')
    .replace(/_/g, ' ')
    .trim() || 'Imported playlist';
}

/**
 * Parse local CSV, JSON, or TSV/text playlist files into one or more neutral playlists.
 * Handles:
 *  - Playlist JSON (`{ playlistName, tracks }`) or array JSON (`[tracks]`)
 *  - Multi-playlist CSVs (`playlists/csv/*.csv` and `sorted_tracks.csv` with `playlist` column)
 *  - Google Takeout `music library songs.csv` (`Video ID, Song Title, Album Title, Artist Name 1..19`)
 *  - Standard Spotify / Soundiiz / Exportify CSV (`Track Name, Artist Name(s), Album Name, Duration (ms), ISRC`)
 *  - Plain `Title - Artist` text lines
 */
function parseImportedFiles(files = []) {
  const playlists = [];
  for (const file of files) {
    const name = String(file?.name || 'playlist.csv');
    const content = String(file?.content || '').replace(/^\uFEFF/, '');
    if (!content.trim()) continue;

    if (name.toLowerCase().endsWith('.json') || content.trim().startsWith('{') || content.trim().startsWith('[')) {
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new Error(`Could not parse JSON file "${name}".`);
      }
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tracks) ? parsed.tracks : [];
      const title = (!Array.isArray(parsed) && parsed?.playlistName) || stemName(name);
      const tracks = list
        .map((item, idx) =>
          normalizeNeutralTrack(
            {
              videoId: item.videoId || item.id || item.origVideoId,
              uri: item.uri || item.spotifyUri || item.url,
              title: item.title || item.name || item.trackName,
              artist: Array.isArray(item.artists) ? item.artists.join(', ') : item.artists || item.artist || item.artistName,
              album: item.album || item.albumName,
              durationMs: item.durationMs ?? item.duration_ms ?? item.duration,
              durationStr: typeof item.duration === 'string' ? item.duration : '',
              isrc: item.isrc,
              genre: item.genre,
              emotion: item.emotion,
              language: item.language,
              country: item.country,
            },
            idx
          )
        )
        .filter((t) => t.title)
        .slice(0, 2000);
      if (tracks.length) playlists.push({ title, tracks });
      continue;
    }

    const firstLine = content.split(/\r?\n/, 1)[0] || '';
    const isDelimited = firstLine.includes('\t') || firstLine.includes(',');
    if (isDelimited) {
      const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
      const rows = parseCsvRows(content, delimiter);
      if (rows.length >= 2) {
        const header = rows[0].map((h) => h.trim().toLowerCase());
        const findCol = (...names) => header.findIndex((h) => names.includes(h));
        const titleIdx = findCol('title', 'song title', 'track', 'track name', 'song', 'song name', 'name');
        const artistIdx = findCol('artists', 'artist', 'artist name', 'artist name(s)', 'singer');
        const multiArtistIdxs = header
          .map((h, i) => (/^artist name \d+$/.test(h) ? i : -1))
          .filter((i) => i >= 0);
        const albumIdx = findCol('album', 'album name', 'album title');
        const durMsIdx = findCol('duration_ms', 'duration (ms)', 'durationms', 'track duration (ms)');
        const durIdx = findCol('duration', 'length', 'time');
        const isrcIdx = findCol('isrc');
        const idIdx = findCol('videoid', 'video id', 'id');
        const uriIdx = findCol('spotify uri', 'track uri', 'uri', 'url', 'spotify url');
        const playlistIdx = findCol('playlist', 'playlists', 'playlist name');
        const genreIdx = findCol('genre');
        const emotionIdx = findCol('emotion', 'mood');
        const langIdx = findCol('language', 'vocal language', 'sung language', 'sung_language');
        const countryIdx = findCol('country', 'artist country', 'artist_country', 'region');

        if (titleIdx >= 0) {
          const grouped = new Map();
          const defaultTitle = stemName(name);
          for (let r = 1; r < rows.length; r++) {
            const cols = rows[r];
            const title = (cols[titleIdx] || '').trim();
            if (!title) continue;
            let artist = artistIdx >= 0 ? (cols[artistIdx] || '').trim() : '';
            if (!artist && multiArtistIdxs.length) {
              artist = multiArtistIdxs.map((i) => (cols[i] || '').trim()).filter(Boolean).join(', ');
            }
            const track = normalizeNeutralTrack(
              {
                videoId: idIdx >= 0 ? cols[idIdx] : uriIdx >= 0 ? cols[uriIdx] : '',
                uri: uriIdx >= 0 ? cols[uriIdx] : idIdx >= 0 ? cols[idIdx] : '',
                title,
                artist,
                album: albumIdx >= 0 ? cols[albumIdx] : '',
                durationMs: durMsIdx >= 0 ? cols[durMsIdx] : durIdx >= 0 ? cols[durIdx] : null,
                assumeDurationMs: durMsIdx >= 0,
                durationStr: durIdx >= 0 ? cols[durIdx] : '',
                isrc: isrcIdx >= 0 ? cols[isrcIdx] : '',
                genre: genreIdx >= 0 ? cols[genreIdx] : '',
                emotion: emotionIdx >= 0 ? cols[emotionIdx] : '',
                language: langIdx >= 0 ? cols[langIdx] : '',
                country: countryIdx >= 0 ? cols[countryIdx] : '',
              },
              r - 1
            );
            const rawPls = playlistIdx >= 0 ? (cols[playlistIdx] || '').split(',').map((s) => s.trim()).filter(Boolean) : [];
            const targetNames = rawPls.length
              ? rawPls.filter((p) => {
                  const low = p.toLowerCase();
                  return low !== 'unassigned' && !low.startsWith('duplicate');
                })
              : [defaultTitle];
            if (!targetNames.length) continue;
            for (const pName of targetNames) {
              if (!grouped.has(pName)) grouped.set(pName, []);
              grouped.get(pName).push({ ...track, position: grouped.get(pName).length });
            }
          }
          // Single-playlist file shouldn't multiply unnecessarily when playlist column is identical across rows
          if (grouped.size === 1 && playlistIdx >= 0) {
            const [onlyKey, onlyTracks] = [...grouped.entries()][0];
            playlists.push({
              title: grouped.size === 1 && name.toLowerCase().includes('_playlist') ? defaultTitle : onlyKey,
              tracks: onlyTracks.slice(0, 2000),
            });
          } else {
            for (const [pName, pTracks] of grouped.entries()) {
              if (pTracks.length) playlists.push({ title: pName.replace(/_/g, ' '), tracks: pTracks.slice(0, 2000) });
            }
          }
          continue;
        }
      }
    }

    // Fallback plain "Title - Artist" text format
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    const fallbackTracks = lines
      .map((line, idx) => {
        const parts = line.split(/\t|\s+[–—-]\s+/);
        return normalizeNeutralTrack({ title: parts[0], artist: parts.slice(1).join(' - ') }, idx);
      })
      .filter((t) => t.title)
      .slice(0, 2000);
    if (fallbackTracks.length) playlists.push({ title: stemName(name), tracks: fallbackTracks });
  }
  return playlists;
}

function csvEscape(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function tracksToCsv(playlistTitle, tracks = []) {
  const hasMeta = tracks.some((t) => t.genre || t.emotion || t.language || t.country);
  const header = ['Playlist', 'Title', 'Artist', 'Album', 'Duration', 'Duration Ms', 'ISRC', 'Source ID', 'URI'];
  if (hasMeta) header.push('Country', 'Genre', 'Emotion', 'Language');
  const rows = [header];
  for (const t of tracks) {
    const row = [
      playlistTitle || '',
      t.title || '',
      t.artist || '',
      t.album || '',
      t.duration || formatDuration(t.durationMs) || '',
      t.durationMs || '',
      t.isrc || '',
      t.videoId || t.id || '',
      t.uri || '',
    ];
    if (hasMeta) row.push(t.country || '', t.genre || '', t.emotion || '', t.language || '');
    rows.push(row);
  }
  return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
}

module.exports = {
  parseDurationMs,
  formatDuration,
  normalizeIsrc,
  extractSpotifyUri,
  extractAppleUri,
  cleanSearchInputs,
  normalize,
  textSimilarity,
  artistSimilarity,
  AUTO_MATCH_MIN_SCORE,
  scoreCandidate,
  score,
  parseCsvRows,
  parseImportedFiles,
  tracksToCsv,
};
