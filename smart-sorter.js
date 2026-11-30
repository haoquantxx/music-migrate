/*
 * Rule-Based Music Classifier, Vibe Auditor & Smart Playlist Splitter (Node.js)
 *
 * Responsibility: Classifies tracks into canonical single-valued `genre`, `emotion`,
 * `language`, and `country` metadata, audits playlists for vibe/language/country clashes,
 * non-songs, and duplicate uploads, and enforces guardrails on LLM-generated playlists.
 *
 * Role in app: Runs in Node.js (loaded by `server.js` and `ai-provider.js`). Gives every
 * listener deterministic sorting/auditing with 0 API keys, and double-checks any Hybrid AI plan.
 *
 * Main flow:
 *   1. Load shared rules from `taxonomy.json` and build case-insensitive lookup Maps/Sets.
 *   2. Canonicalize artist/title text (`canonicalSongKey()`) for cross-upload duplicate detection.
 *   3. Classify each track (`classifyTrack()`): non-song check -> genre -> script language -> emotion -> strict country rule.
 *   4. Audit whole playlists (`auditPlaylist()`): regional scope check, vibe-family coherence, and split suggestions.
 *   5. Build built-in plans (`buildSmartPlaylistPlan()`) or sanitize Hybrid LLM plans (`validateAndEnrichPlan()`).
 *
 * Prerequisite concepts: Unicode normalization (NFKD/NFKC), Unicode script blocks, Sets/Maps,
 * regular expressions, non-obvious sorting domain rules (artist origin vs. vocal language).
 */
/**
 * Universal, rule-based music classifier, anti-mistake vibe auditor, and zero-key
 * Smart Playlist Organizer backed by taxonomy.json.
 *
 * Designed to prevent common sorting bugs for ANY listener:
 *   - Catch-all mixed vibe dumps (e.g. Afrobeats mixed with Bossa Nova, Rock, Reggae)
 *   - Decorative country/mood prefixes on genres ("Brazilian Phunk" -> "Phonk", "Russian Pop" -> "Pop")
 *   - Vocal language mismatches inside country/language playlists (artist origin != singing language)
 *   - Non-song DJ sets / Boiler Room videos / tutorials / interviews sneaking into playlists
 *   - Duplicate tracks across alternate uploads
 */

// ─────────────────────────────────────────────
// Taxonomy loading & rule tables
// ─────────────────────────────────────────────

const fs = require('node:fs');
const path = require('node:path');
const { cleanSearchInputs, parseDurationMs } = require('./catalog-utils');

const TAXONOMY_PATH = path.join(__dirname, 'taxonomy.json');
const taxonomy = JSON.parse(fs.readFileSync(TAXONOMY_PATH, 'utf8'));

// Build case-insensitive Map/Set structures once at module startup so auditing 1,000+ tracks stays fast.
const DIRECT_GENRE_CI = new Map(
  Object.entries(taxonomy.direct_genre_map || {}).map(([k, v]) => [k.toLowerCase(), v])
);
const KEEP_EXCEPTIONS = new Set(taxonomy.genre_keep_exceptions || []);
const BROAD_COUNTRY_BAN = new Set((taxonomy.broad_country_banlist || []).map((c) => c.toLowerCase()));
const GENRE_FAMILY_CI = new Map(
  Object.entries(taxonomy.genre_families || {}).map(([k, v]) => [k.toLowerCase(), v])
);
const PREFIX_RES = (taxonomy.country_prefix_patterns || []).map((pat) => new RegExp(pat, 'i'));

const GENRE_BUCKET_BY_GENRE = new Map();
for (const bucket of taxonomy.vibe_buckets || []) {
  for (const genre of bucket.genres || []) {
    GENRE_BUCKET_BY_GENRE.set(genre.toLowerCase(), bucket);
  }
}

// Ordered specificity table: subgenres & distinctive artists appear BEFORE broad parents (e.g. Phonk / Electro-Swing before House / Pop).
const GENRE_RULES = [
  ['Phonk', ['phonk', 'phunk', 'montagem', 'automotivo', 'ultra slowed', 'drift phonk']],
  ['Baile Funk', ['baile funk', 'funk carioca', 'mc fioti', 'mc kevinho', 'pedro sampaio']],
  ['Afrobeats', ['afrobeats', 'afropop', 'afrobeat', 'amapiano', 'burna boy', 'rema', 'ckay', 'spinall', 'amaarae', 'wizkid', 'asake', 'tems', 'kabza de small']],
  ['Bossa Nova', ['bossa nova', 'tom jobim', 'antonio carlos jobim', 'joao gilberto', 'joão gilberto', 'garota de ipanema', 'stan getz']],
  ['MPB', ['mpb', 'musica popular brasileira', 'caetano veloso', 'jorge ben', 'rodrigo amarante', 'duda beat', 'chico buarque', 'elis regina']],
  ['Reggae', ['reggae', 'bob marley', 'peter tosh', 'brushy one string', 'tiken jah fakoly', 'damian marley', 'dub']],
  ['Electro-Swing', ['electro-swing', 'electro swing', 'caravan palace', 'parov stelar', 'big bad voodoo daddy', 'wolfgang lohr']],
  ['Instrumental Score', ['instrumental score', 'film score', 'soundtrack', 'hans zimmer', 'ramin djawadi', 'yanni', 'carolina eyck', 'ludovico einaudi', 'max richter', 'trevor jones']],
  ['Lo-Fi', ['lo-fi', 'lofi', 'chillhop', 'beats to relax', 'study beats']],
  ['Acid', ['acid techno', 'acid house', 'acid arab', 'acid blood', '303', 'acid']],
  ['Tropical House', ['tropical house', 'kygo', 'robin schulz', 'lost frequencies', 'felix jaehn', 'sam feldt', 'matoma', 'jonas blue', 'super-hi']],
  ['Melodic Techno', ['melodic techno', 'afterlife', 'anyma', 'artbat', 'argy', 'korolova']],
  ['Melodic House', ['melodic house', 'organic house', 'deep house', 'monolink', 'rüfüs', 'rufus du sol', 'flume', 'parra for cuva', 'vicetone', 'goldfish']],
  ['Hardstyle', ['hardstyle', 'rawstyle', 'frenchcore', 'uptempo', 'sub zero project', 'brennan heart', 'headhunterz', 'darren styles', 'dr. peacock', 'jebroer']],
  ['Hardbass', ['hardbass', 'russian village boys', 'gspd', 'xs project', 'dj blyatman']],
  ['Techno', ['hard techno', 'hardtechno', 'hardtekk', 'tekkno', 'techno', 'schranz', 'brutalismus', 'klangkuenstler', 'i hate models', 'nico moreno', 'fantasm', 'vieze asbak']],
  ['Psytrance', ['psytrance', 'psy-trance', 'vini vici', 'infected mushroom', 'mandragora', 'ghost rider']],
  ['Dubstep', ['dubstep', 'skrillex', 'zeds dead', 'excision', 'kayzo']],
  ['Drum and Bass', ['drum and bass', 'drum & bass', 'dnb', 'liquid dnb', 'pendulum', 'kenya grace']],
  ['Big Room', ['big room', 'festival edm', 'hardwell', 'blasterjaxx', 'kshmr', 'ummet ozcan', 'dimitri vegas', 'timmy trumpet', 'martin garrix', 'tiësto']],
  ['Eurodisco', ['eurodisco', 'italo disco', 'modern talking', 'boney m', 'c.c. catch', 'ricchi e poveri', 'bad boys blue', 'al bano']],
  ['Eurodance', ['eurodance', "gigi d'agostino", 'basshunter', 'eiffel 65', 'haddaway', 'sash!']],
  ['House', ['french house', 'tech house', 'polo & pan', 'fatboy slim', 'mall grab', 'disclosure', 'fred again', 'house']],
  ['Synthwave', ['synthwave', 'retrowave', 'outrun', 'kavinsky', 'carpenter brut', 'sovietwave']],
  ['Darkwave', ['darkwave', 'coldwave', 'cold wave', 'boy harsher', 'she past away', 'mareux', 'mr.kitty', 'plenka']],
  ['Post-Punk', ['post-punk', 'post punk', 'molchat doma', 'kino', 'кино', 'joy division', 'sadsvit', 'vtoroi ka', 'буерак']],
  ['Synth-Pop', ['synth-pop', 'synthpop', 'depeche mode', 'new order', 'mgmt', 'crystal castles']],
  ['Hyperpop', ['hyperpop', '100 gecs', 'sophie', 'horsegiirl', 'elyotto', 'alice gas', 'kim petras', 'dorian electra']],
  ['Electropop', ['electropop', 'dance-pop', 'charli xcx', 'lady gaga', 'troye sivan', 'caroline polachek']],
  ['Cloud Rap', ['cloud rap', 'bladee', 'yung lean', 'ecco2k']],
  ['Emo Rap', ['emo rap', 'lil peep', 'xxxtentacion', 'juice wrld', '$uicideboy$']],
  ['Alt-R&B', ['alt-r&b', 'alternative r&b', 'frank ocean', 'the neighbourhood', 'chase atlantic', 'joji']],
  ['Indie Pop', ['indie pop', 'bedroom pop', 'aurora', 'lana del rey', 'billie eilish']],
  ['Dream Pop', ['dream pop', 'beach house', 'alvvays', 'cocteau twins']],
  ['Industrial Metal', ['industrial metal', 'neue deutsche härte', 'rammstein', 'eisbrecher', 'lindemann']],
  ['Power Metal', ['power metal', 'powerwolf', 'sabaton', 'blind guardian', 'dragonforce', 'wind rose']],
  ['Folk Metal', ['folk metal', 'viking metal', 'eluveitie', 'korpiklaani', 'tyr', 'finntroll', 'skálmöld', 'turisas', 'the hu']],
  ['Nu-Metal', ['nu-metal', 'nu metal', 'slipknot', 'korn', 'marilyn manson', 'system of a down', 'linkin park']],
  ['Medieval Folk', ['medieval folk', 'bardcore', 'tavern', 'faun', 'skald', 'heilung', 'alestorm']],
  ['Folk Rock', ['folk rock', 'protest folk', 'bob dylan', 'joan baez', 'leonard cohen', 'mamas & the papas', 'mamas and the papas']],
  ['Hard Rock', ['hard rock', 'black sabbath', 'ac/dc', 'led zeppelin', 'aerosmith', 'deep purple', 'ghost', 'bon jovi']],
  ['Pop-Punk', ['pop-punk', 'pop punk', 'blink-182', 'sum 41', 'my chemical romance']],
  ['Alternative Rock', ['alternative rock', 'alt-rock', 'grunge', 'radiohead', 'nirvana', 'fontaines d.c.', 'arctic monkeys']],
  ['Vocal Jazz', ['vocal jazz', 'crooner', 'frank sinatra', 'ella fitzgerald', 'the ink spots', 'bing crosby', 'nat king cole', 'cab calloway']],
  ['Chanson', ['chanson', 'estrada', 'charles aznavour', 'jacques brel', 'edith piaf', 'édith piaf', 'joe dassin', 'dalida', 'françoise hardy', 'francoise hardy', 'france gall', 'sylvie vartan', 'yves montand', 'georges brassens', 'serge gainsbourg']],
  ['Turbo-Folk', ['turbo-folk', 'turbo folk', 'azis', 'ceca', 'neda ukraden', 'tanja savic']],
  ['Comedy Rap', ['comedy rap', 'bbno$', 'yung gravy', 'lonely island']],
  ['Pop Rap', ['pop rap', 'oliver tree', 'pitbull', 'flo rida']],
  ['Trap', ['trap', 'playboi carti', 'travis scott', '21 savage', 'higher brothers', 'apashe']],
  ['Hip-Hop', ['hip-hop', 'hip hop', 'rap', 'drill', 'deutschrap', 'eminem', 'dr. dre', 'die antwoord', 'princess nokia']],
  ['Reggaeton', ['reggaeton', 'urbano', 'daddy yankee', 'bad bunny', 'don omar']],
  ['Country', ['country', 'johnny cash', 'marty robbins', 'dolly parton', 'john denver']],
  ['Comedy', ['parody', 'meme', 'comedy', 'tommy cash', 'little big']],
  ['Pop', ['madonna', 'katy perry', 'dua lipa', 'taylor swift', 'beyoncé', 'beyonce', 'shakira', 'britney spears', 'rihanna', 'bruno mars', 'ed sheeran']],
];

const EMOTION_KEYWORDS = [
  ['Aggressive', ['phonk', 'baile funk', 'hardstyle', 'hardbass', 'industrial metal', 'power metal', 'folk metal', 'nu-metal', 'gangsta', 'drill', 'trap', 'acid']],
  ['Melancholic', ['post-punk', 'darkwave', 'emo rap', 'sad', 'hurt', 'broken', 'alone', 'cry', 'goodbye', 'tear']],
  ['Euphoric', ['big room', 'tropical house', 'eurodance', 'edm', 'euphoric', 'sun', 'holiday']],
  ['Atmospheric', ['melodic techno', 'melodic house', 'organic house', 'dream pop', 'synthwave', 'instrumental score', 'ambient', 'slowed']],
  ['Playful', ['comedy', 'comedy rap', 'electro-swing']],
  ['Nostalgic', ['vocal jazz', 'chanson', 'estrada', 'eurodisco', 'folk rock', 'country']],
  ['Romantic', ['ballad', 'love', 'amour', 'amor']],
  ['Chill', ['indie pop', 'alt-r&b', 'lo-fi', 'bossa nova', 'mpb', 'afrobeats', 'reggae']],
  ['Energetic', ['techno', 'house', 'electropop', 'pop-punk', 'hard rock', 'rock', 'hip-hop', 'rap', 'reggaeton', 'turbo-folk']],
];

const LATIN_LANG_CUES = [
  ['Portuguese', ['bossa', 'mpb', 'samba', 'garota', 'ipanema', 'chove chuva', 'sozinho', 'montagem', 'baile', 'funk carioca', 'você', 'coração', 'saudade']],
  ['Spanish', ['reggaeton', 'corridos', 'te quiero', 'bailando', 'la camisa', 'amor mío', 'el perdón', 'con calma', 'despacito']],
  ['French', ['chanson', 'ne me quitte pas', 'la vie en rose', 'sous le ciel', 'je veux', 'amour plastique', 'aujourd', 'toujours', "l'amour", 'de lamour', 'le temps', 'tous les gar', 'mon amant', 'laisse tomber', 'emmenez-moi', "je t'aime"]],
  ['German', ['schrei nach liebe', 'du hast', 'deutschrap', 'vielleicht', 'schmerzen', 'liebe', 'nacht', 'herz', 'kleine']],
  ['Turkish', ['sevgi', 'yalan', 'aşk', 'kalbim', 'gözlerin', 'şarkı', 'beni']],
  ['Italian', ['felicità', 'italo disco', 'amore mio', 'ti amo', 'sarà perché', 'cantare']],
  ['Polish', ['ż', 'ć', 'ł', 'ń', 'ś', 'ź']],
];

// Playlist titles that unambiguously specify artist country scope (vs vocal language scope below).
const COUNTRY_HINT_TARGETS = new Map([
  ['germany', ['Germany']],
  ['deutschland', ['Germany']],
  ['france', ['France', 'Belgium', 'Canada']],
  ['russia', ['Russia', 'Ukraine', 'Belarus']],
  ['china', ['China', 'Taiwan', 'Hong Kong']],
  ['japan', ['Japan']],
  ['korea', ['South Korea', 'Korea']],
  ['south korea', ['South Korea', 'Korea']],
  ['israel', ['Israel']],
  ['italy', ['Italy']],
  ['spain', ['Spain', 'Mexico', 'Argentina', 'Colombia', 'Chile', 'Peru', 'Cuba', 'Puerto Rico', 'Dominican Republic']],
  ['brazil', ['Brazil']],
  ['poland', ['Poland']],
  ['turkey', ['Turkey']],
  ['greece', ['Greece']],
  ['kazakhstan', ['Kazakhstan']],
  ['uzbekistan', ['Uzbekistan', 'Azerbaijan', 'Iran', 'Kyrgyzstan']],
  ['balkans', ['Serbia', 'Albania', 'Romania', 'Bulgaria', 'Bosnia', 'Bosnia & Herzegovina', 'Croatia', 'North Macedonia']],
  ['india', ['India']],
  ['pakistan', ['Pakistan']],
  ['georgia', ['Georgia']],
]);

const LANGUAGE_HINT_TARGETS = new Map([
  ['german', ['German']],
  ['deutsch', ['German']],
  ['french', ['French']],
  ['russian', ['Russian', 'Ukrainian']],
  ['chinese', ['Chinese']],
  ['mandopop', ['Chinese']],
  ['cantopop', ['Chinese']],
  ['japanese', ['Japanese']],
  ['korean', ['Korean']],
  ['k-pop', ['Korean']],
  ['arabic', ['Arabic']],
  ['arab', ['Arabic']],
  ['turkish', ['Turkish']],
  ['hebrew', ['Hebrew']],
  ['italian', ['Italian']],
  ['spanish', ['Spanish']],
  ['polish', ['Polish']],
  ['greek', ['Greek']],
  ['kazakh', ['Kazakh']],
  ['persian', ['Persian']],
  ['uzbek', ['Uzbek', 'Persian', 'Azerbaijani', 'Uyghur', 'Kyrgyz']],
]);

// Matches parenthetical release editions like "(2020 Remaster)", "[Radio Edit]", "(Live in Paris)" for dedupe comparison.
const STRIP_SUFFIX_RE =
  /\s*[\(\[](?:official(?:\s+(?:music\s+)?video|\s+audio|\s+lyric\s+video|\s+mv)?|lyric\s+video|lyrics|audio|hd|4k|hq|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|(?:original\s+)?radio\s+(?:edit|mix)|single\s+(?:edit|version)|album\s+version|version\s+edit|ao\s+vivo|with\s+band|live(?:\s+(?:at|in|on|from)\s+[^\)\]]+)?|(?:feat\.|ft\.|with)\s+[^\)\]]+|topic|explicit|clean)[\)\]]/gi;

// ─────────────────────────────────────────────
// Unicode normalization & canonical track keys
// ─────────────────────────────────────────────

/**
 * Strips combining diacritical marks using NFKD (Unicode Compatibility Decomposition — turns `"é"` into `"e"` + mark and removes the mark).
 *
 * @param {*} text - Input string.
 * @returns {string} Accent-free text.
 */
function foldDiacritics(text) {
  return String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * Converts text into lowercase Unicode words/numbers with apostrophes removed so `"L'Amour"` matches `"Lamour"`.
 *
 * @param {*} text - Input string.
 * @returns {string} Cleaned alphanumeric words separated by spaces.
 */
function cleanAlnum(text) {
  return foldDiacritics(text)
    .toLowerCase()
    // Strip straight and curly apostrophes/backticks (e.g. "l'amour" -> "lamour")
    .replace(/['\u2018\u2019`]/g, '')
    // Replace remaining punctuation with spaces while keeping non-Latin letters (\p{L}) and digits (\p{N})
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts the normalized lead artist name before collaboration separators (`,`, `&`, `feat.`, `ft.`, `x`).
 *
 * @param {*} artists - Raw artist credits string.
 * @returns {string} Normalized primary artist token.
 */
function primaryArtistToken(artists) {
  const norm = String(artists || '').normalize('NFKC').trim();
  if (!norm) return '';
  const parts = norm
    .split(/\s*(?:,|&|•|\||\bfeat\.?\b|\bft\.?\b|\bx\b|\band\b)\s*/i)
    .map(cleanAlnum)
    .filter(Boolean);
  return parts[0] || cleanAlnum(norm);
}

/**
 * Repeatedly strips stacked edition tags from the end of a title (e.g., `"Song (Official Video) [2021 Remaster]"` -> `"Song"`).
 *
 * @param {*} title - Raw track title.
 * @returns {string} Clean base title without trailing edition suffixes.
 */
function stripEditionNoise(title) {
  let t = String(title || '').normalize('NFKC').trim();
  let prev = null;
  // Loop until fixed point in case two parenthetical tags were stacked back-to-back.
  while (prev !== t) {
    prev = t;
    t = t.replace(STRIP_SUFFIX_RE, '').trim();
  }
  return t.replace(/\s+-\s+(?:official\s+(?:music\s+)?video|official\s+audio|topic)$/i, '').trim();
}

/**
 * Builds a canonical deduplication key (`"<primary-artist>::<base-title>"`) so re-uploads of the same track collide.
 *
 * @param {string} artist - Track artist string.
 * @param {string} title - Track title string.
 * @returns {string} Canonical duplicate-detection key.
 */
function canonicalSongKey(artist, title) {
  const cleaned = cleanSearchInputs({ artist, title });
  const baseTitle = stripEditionNoise(cleaned.title || title);
  const tKey = cleanAlnum(baseTitle);
  const aKey = primaryArtistToken(cleaned.artist || artist);
  return aKey ? `${aKey}::${tKey}` : tKey;
}

// ─────────────────────────────────────────────
// Genre, country, language, non-song & emotion classification
// ─────────────────────────────────────────────

/**
 * Normalizes noisy genre labels by resolving synonyms and stripping decorative country/mood prefixes (`"Russian Pop"` -> `"Pop"`).
 *
 * @param {*} rawGenre - Input genre string (from AI or CSV).
 * @returns {string} Canonical genre name, or `'Unknown'`.
 */
function normalizeGenre(rawGenre) {
  let g = String(rawGenre || '').replace(/\s+/g, ' ').trim();
  if (!g) return 'Unknown';
  if (KEEP_EXCEPTIONS.has(g)) return g;
  const low = g.toLowerCase();
  if (DIRECT_GENRE_CI.has(low)) return DIRECT_GENRE_CI.get(low);
  if (low.includes('phonk') || low.includes('phunk')) return 'Phonk';
  if (low.includes('hard techno') || low.includes('hardtekk') || low.includes('hardtechno')) return 'Techno';
  if (/\s+edm$/.test(low) && low !== 'edm') {
    const base = g.replace(/\s+edm$/i, '').trim();
    g = DIRECT_GENRE_CI.get(base.toLowerCase()) || base;
  }
  for (const rx of PREFIX_RES) {
    const candidate = g.replace(rx, '').trim();
    if (candidate && candidate !== g && !KEEP_EXCEPTIONS.has(g)) {
      return DIRECT_GENRE_CI.get(candidate.toLowerCase()) || candidate;
    }
  }
  return g;
}

/**
 * Rejects umbrella region/language labels (`"Latin America"`, `"Chinese"`, `"International"`) that violate the specific-country rule.
 *
 * @param {*} country - Candidate artist country label.
 * @returns {boolean} True if missing, banned region, or grouped with `&` (except genuine country names like Trinidad & Tobago).
 */
function isBroadCountry(country) {
  const c = String(country || '').trim();
  if (!c) return true;
  if (BROAD_COUNTRY_BAN.has(c.toLowerCase())) return true;
  return c.includes('&') && c !== 'Trinidad & Tobago' && c !== 'Bosnia & Herzegovina';
}

/**
 * Maps a normalized genre to its broader sonic vibe family (`taxonomy.json` `genre_families`) for clash checks.
 *
 * @param {string} genre - Raw or canonical genre name.
 * @returns {string} Vibe family slug, or empty string if unknown.
 */
function vibeFamilyForGenre(genre) {
  const g = normalizeGenre(genre);
  if (!g || g === 'Unknown') return '';
  return GENRE_FAMILY_CI.get(g.toLowerCase()) || g.toLowerCase();
}

/**
 * Infers likely vocal language from Unicode scripts (Korean before Japanese Kana before Chinese Han) or Latin cues.
 *
 * @param {*} text - Track title string.
 * @returns {string} Inferred language name (e.g., `'Korean'`, `'Japanese'`, `'French'`), or `'Unknown'`.
 * Gotchas: FIXME: `LATIN_LANG_CUES` checks substring inclusion (`low.includes(cue)`), so short Polish characters or unanchored cues can false-match substrings unless checked with word boundaries.
 */
function detectScriptLanguage(text) {
  const s = String(text || '');
  if (!s.trim()) return 'Unknown';
  // Arabic script block U+0600..U+06FF: distinguish Persian-specific letters (`پ چ ژ گ ک ی`) from Arabic.
  if (/[\u0600-\u06FF]/.test(s)) return /[پچژگکی]/.test(s) ? 'Persian' : 'Arabic';
  if (/[\u0590-\u05FF]/.test(s)) return 'Hebrew';
  // Check Hangul (\uAC00-\uD7AF) & Kana (\u3040-\u30FF) BEFORE CJK Han (\u4E00-\u9FFF) so Japanese Kanji tracks with Kana don't misclassify as Chinese.
  if (/[\uAC00-\uD7AF]/.test(s)) return 'Korean';
  if (/[\u3040-\u30FF]/.test(s)) return 'Japanese';
  if (/[\u4E00-\u9FFF]/.test(s)) return 'Chinese';
  if (/[\u0370-\u03FF]/.test(s)) return 'Greek';
  if (/[\u10A0-\u10FF]/.test(s)) return 'Georgian';
  if (/[\u0900-\u097F]/.test(s)) return 'Hindi';
  if (/[А-Яа-яЁё]/.test(s)) {
    if (/[әөүұқғһң]/i.test(s)) return 'Kazakh';
    if (/[єіїґ]/i.test(s)) return 'Ukrainian';
    return 'Russian';
  }
  const low = s.toLowerCase();
  for (const [lang, cues] of LATIN_LANG_CUES) {
    if (cues.some((cue) => low.includes(cue))) return lang;
  }
  if (/\b(?:the|you|your|you're|we're|they're|i'm|it's|don't|can't|won't|would|should|could|with|from|this|that|what|when|where|which|who|why|about|never|always|again)\b/i.test(s)) {
    return 'English';
  }
  return 'Unknown';
}

/**
 * Flags non-song YouTube uploads (long live DJ sets over `max_single_song_seconds`, year-stamped mixes, tutorials, interviews).
 *
 * @param {object} [track={}] - Normalized track object.
 * @returns {string|null} Diagnostic non-song reason code, or null if the track looks like a normal song.
 */
function detectNonSong(track = {}) {
  const rules = taxonomy.non_song_rules || {};
  const maxSec = Number(rules.max_single_song_seconds || 1200);
  const durMs = track.durationMs ?? parseDurationMs(track.duration);
  const durSec = durMs ? Math.round(durMs / 1000) : null;
  const title = String(track.title || '');
  const artist = String(track.artist || '');
  if (durSec && durSec > maxSec) return `long_video_${durSec}s_likely_liveset_or_mix`;
  // Over 12 minutes ending with a 20xx year usually indicates a festival/live set recording (e.g., "Boiler Room 2024").
  if (durSec && durSec > 720 && /\b20\d{2}$/.test(title.trim())) return `long_video_${durSec}s_year_mix_or_set`;
  const combined = `${artist} ${title}`.toLowerCase();
  for (const kw of rules.title_or_artist_keywords || []) {
    if (combined.includes(String(kw).toLowerCase())) return `keyword:${kw}`;
  }
  return null;
}

/**
 * Matches title/artist/album metadata against the ordered `GENRE_RULES` table when no genre tag exists.
 *
 * @param {object} track - Normalized track object.
 * @returns {string} Matched canonical genre, or `'Unknown'`.
 */
function inferGenreFromText(track) {
  const hay = `${track.title || ''} ${track.artist || ''} ${track.album || ''}`.toLowerCase();
  if (/\b(?:instrumental|karaoke|piano cover)\b/.test(hay) && /\b(?:score|ost|theme|symphony|soundtrack)\b/.test(hay)) {
    return 'Instrumental Score';
  }
  for (const [genre, kws] of GENRE_RULES) {
    for (const kw of kws) {
      if (kw.length <= 4) {
        // Short keywords (<=4 chars like "dub", "rap", "mpb", "ost") require word boundaries so "love" doesn't match inside words.
        if (new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(hay)) return genre;
      } else if (hay.includes(kw)) {
        return genre;
      }
    }
  }
  return 'Unknown';
}

/**
 * Infers a single emotional mood tag from genre + title clues when none was supplied.
 *
 * @param {string} genre - Canonical genre string.
 * @param {string} title - Track title.
 * @returns {string} Valid mood label or `'Unknown'`.
 */
function inferEmotionFromText(genre, title) {
  const hay = `${genre === 'Unknown' ? '' : genre} ${title || ''}`.toLowerCase().trim();
  if (!hay) return 'Unknown';
  for (const [emotion, kws] of EMOTION_KEYWORDS) {
    if (kws.some((kw) => hay.includes(kw))) return emotion;
  }
  return genre && genre !== 'Unknown' ? 'Energetic' : 'Unknown';
}

/**
 * Assigns single-valued `genre`, `emotion`, `language`, `country`, `vibeFamily`, and `nonSongReason` to one track.
 *
 * @param {object} [track={}] - Track metadata object.
 * @returns {object} Track classification summary record.
 */
function classifyTrack(track = {}) {
  const nonSongReason = detectNonSong(track);
  const titleText = String(track.title || '');
  const text = `${titleText} ${track.artist || ''}`;
  const rawGenre = track.genre ? normalizeGenre(track.genre) : '';
  const genre = rawGenre && rawGenre !== 'Unknown' ? rawGenre : inferGenreFromText(track);
  const rawLang = String(track.language || '').trim();
  const isInst = /\b(?:instrumental|symphony|quartet|orchestra)\b/i.test(text) || ['Instrumental Score', 'Classical', 'Instrumental'].includes(genre);
  const inferredLang = detectScriptLanguage(titleText);
  const language = rawLang && rawLang !== 'Unknown'
    ? rawLang
    : isInst && (inferredLang === 'Unknown' || inferredLang === 'English')
      ? 'Instrumental'
      : inferredLang;
  const rawEmotion = String(track.emotion || '').trim();
  const emotion = rawEmotion && (taxonomy.valid_emotions || []).includes(rawEmotion) ? rawEmotion : inferEmotionFromText(genre, track.title);
  // Country must come from verified artist metadata, NEVER guessed from sung language
  const rawCountry = String(track.country || '').trim();
  const country = rawCountry && rawCountry !== 'Unknown' && !isBroadCountry(rawCountry) ? rawCountry : 'Unknown';
  const confidence = (track.genre && track.language && genre !== 'Unknown' && language !== 'Unknown')
    ? 'high'
    : (genre !== 'Unknown' || language !== 'Unknown')
      ? 'medium'
      : 'low';
  const vibeFamily = vibeFamilyForGenre(genre);
  return {
    videoId: track.videoId || track.id || '',
    genre,
    emotion,
    language,
    country,
    vibeFamily,
    nonSongReason,
    confidence,
    reason: track.genre ? `Normalized existing tag (${genre}) · ${language} · ${emotion}` : `Inferred from title/artist/script clues (${genre} · ${language})`,
  };
}

// ─────────────────────────────────────────────
// Per-user sorting preferences & scope detection
// ─────────────────────────────────────────────

const EUROPEAN_COUNTRIES = new Set([
  'France', 'Italy', 'Germany', 'Spain', 'Portugal', 'Belgium', 'Netherlands',
  'Austria', 'Switzerland', 'Sweden', 'Norway', 'Denmark', 'Finland', 'Greece',
  'Poland', 'Czechia', 'Czech Republic', 'Hungary', 'Romania', 'United Kingdom',
  'UK', 'Ireland', 'Russia', 'Ukraine', 'Belarus', 'Serbia', 'Croatia', 'Bulgaria',
  'Bosnia & Herzegovina', 'Albania', 'North Macedonia', 'Moldova', 'Lithuania',
  'Latvia', 'Estonia', 'Slovakia', 'Slovenia', 'Iceland',
]);
const OLD_EUROPEAN_GENRES = new Set(['Chanson', 'Estrada', 'Eurodisco', 'Disco', 'Italo Disco']);
const OLD_EUROPEAN_RETRO_GENRES = new Set(['Vocal Jazz', 'Classical', 'Opera', 'Folk', 'Folk Rock', 'Ballad', 'Eurodance']);
const OLD_EUROPEAN_LANGUAGES = new Set(['French', 'Italian', 'German', 'Spanish', 'Portuguese', 'Polish', 'Greek', 'Russian', 'Ukrainian', 'Dutch', 'Swedish']);

/**
 * Checks whether a classified track belongs to classic/retro European repertoire (for opt-in Old European grouping).
 *
 * @param {object} track - Source track metadata.
 * @param {object} info - Normalized classification record from `classifyTrack()`.
 * @returns {boolean} True when genre/era and European origin/language match classic European repertoire.
 */
function isOldEuropeanTrack(track, info) {
  if (!info || info.nonSongReason) return false;
  if (OLD_EUROPEAN_GENRES.has(info.genre)) return true;
  if (!OLD_EUROPEAN_RETRO_GENRES.has(info.genre)) return false;
  return EUROPEAN_COUNTRIES.has(info.country) || OLD_EUROPEAN_LANGUAGES.has(info.language) || Boolean(track?.country && EUROPEAN_COUNTRIES.has(track.country));
}

/**
 * Parses free-text DB `preferences` and per-run `userRequest` into deterministic sorting directives.
 * Evaluates clauses in order so a per-run `userRequest` can override saved defaults cleanly without leaking across users.
 *
 * @param {string} [preferences=''] - Saved user preferences loaded from Postgres (`user_preferences`).
 * @param {string} [userRequest=''] - Optional per-run instruction typed into the UI prompt box.
 * @returns {object} Normalized directive object `{ hasSavedPreferences, oldEuropeanMode, separateLanguages, strictLanguageMatch, allowMixedVibes, groupIndiaPakistan, splitGreaterChina, appliedRules }`.
 */
function parseSortingPreferences(preferences = '', userRequest = '') {
  const savedText = String(preferences || '').trim();
  const reqText = String(userRequest || '').trim();
  const clauses = [...savedText.split(/[\r\n.!?;]+/), ...reqText.split(/[\r\n.!?;]+/)]
    .map((c) => c.trim())
    .filter(Boolean);

  let oldEuropeanMode = null;
  let separateLanguages = null;
  let strictLanguageMatch = true;
  let allowMixedVibes = false;
  let groupIndiaPakistan = false;
  let splitGreaterChina = false;

  const negationRe = /\b(?:do\s+not|don'?t|dont|never|avoid|without|doesn'?t|must\s+not|should\s+not|shouldn'?t|not)\b|don'?t\s+care\b/i;

  for (const clause of clauses) {
    const hasNeg = negationRe.test(clause);

    if (/\b(?:(?:old|classic|vintage|retro|older|traditional)\s+european|european\s+classics?|old\s+europe)\b/i.test(clause)) {
      if (hasNeg || /\b(?:distinct|apart)\b|\bsplit\b|\bkeep\b[^.!;\n]*\bseparate\b/i.test(clause)) {
        // Explicit "don't care to group together" or "keep distinct" takes precedence over grouping together.
        oldEuropeanMode = 'separate';
      } else if (/\b(?:group|combine|merge|bundle|put|keep)\b/i.test(clause)) {
        oldEuropeanMode = 'together';
      }
    }

    if (/\b(?:vocal\s+)?languages?\b|\blanguage\s+mix(?:es)?\b|\bsung\s+languages?\b/i.test(clause)) {
      if (/\b(?:do\s+not|don'?t|dont|never|ignore|skip)\b[^.!;\n]*\b(?:separate|split|check|mismatch|language)|mix\s+languages|\blanguage\s+(?:does\s+not|doesn'?t)\s+matter/i.test(clause)) {
        separateLanguages = false;
      } else if (/\b(?:separate|distinct|verify|group\s+by\s+language)\b/i.test(clause)) {
        separateLanguages = true;
      }
    }

    if (/\b(?:ignore|allow|skip)\b[^.!;\n]*\b(?:english|language\s+mismatch|wrong\s+language)\b/i.test(clause)) {
      strictLanguageMatch = false;
    } else if (/\bnever\s+infer\b[^.!;\n]*\blanguage\b|\bgerman\s+playlists\s+should\s+not\b/i.test(clause)) {
      strictLanguageMatch = true;
    }

    if (/\b(?:allow\s+mixed|mix\s+vibes|ignore\s+vibe|don'?t\s+split\s+(?:by\s+)?(?:genre|vibe)|do\s+not\s+split\s+(?:by\s+)?(?:genre|vibe))\b/i.test(clause)) {
      allowMixedVibes = true;
    }

    if (/\bindia\b[^.!;\n]*\bpakistan\b[^.!;\n]*\b(?:together|combine|same|group)\b|\bgroup\s+india\s+and\s+pakistan\b/i.test(clause)) {
      groupIndiaPakistan = !hasNeg;
    }

    if (/\b(?:china|taiwan|hong\s+kong)\b[^.!;\n]*\b(?:separate|apart|distinct)\b/i.test(clause)) {
      splitGreaterChina = !hasNeg;
    } else if (/\bgroup\s+chinese(?:-language)?\s+songs\s+together\b/i.test(clause)) {
      splitGreaterChina = false;
    }
  }

  if (separateLanguages === false) strictLanguageMatch = false;

  const appliedRules = [];
  if (oldEuropeanMode === 'together') appliedRules.push('Group old European songs together');
  if (oldEuropeanMode === 'separate') appliedRules.push('Keep old European styles separate');
  if (separateLanguages === false) appliedRules.push('Skip separate vocal-language mixes');
  if (separateLanguages === true) appliedRules.push('Keep vocal languages separate');
  if (!strictLanguageMatch && separateLanguages !== false) appliedRules.push('Allow mixed vocal languages in country lists');
  if (allowMixedVibes) appliedRules.push('Allow mixed vibe families');
  if (groupIndiaPakistan) appliedRules.push('Group India & Pakistan together');
  if (splitGreaterChina) appliedRules.push('Keep China / Taiwan / Hong Kong separate');

  return {
    hasSavedPreferences: Boolean(savedText),
    oldEuropeanMode,
    separateLanguages,
    strictLanguageMatch,
    allowMixedVibes,
    groupIndiaPakistan,
    splitGreaterChina,
    appliedRules,
  };
}

/**
 * Determines whether a playlist name expresses a Country rule (`"France"`), a Vocal Language rule (`"French Mix"`), or neither (`'none'`).
 *
 * @param {string} playlistTitle - Playlist name being audited.
 * @param {object} [parsedPrefs={}] - Directive overrides from `parseSortingPreferences()`.
 * @returns {{mode: 'country'|'language'|'none', expectedCountries: Array<string>, expectedLanguages: Array<string>}} Expected rule scope.
 */
function resolvePlaylistScope(playlistTitle, parsedPrefs = {}) {
  const cleaned = cleanAlnum(playlistTitle);
  const tokens = cleaned.split(' ').filter(Boolean);
  const filler = new Set(['playlist', 'list', 'music', 'songs', 'tracks', 'track', 'artist', 'artists', 'only']);
  const langMod = new Set(['mix', 'language', 'lang', 'vocal', 'vocals', 'lyrics', 'sung', 'hits']);
  const coreCountryTokens = tokens.filter((t) => !filler.has(t));
  const coreCountryName = coreCountryTokens.join(' ');
  const hasExplicitLangWord = tokens.some((t) => langMod.has(t));

  /**
   * Resolves expected country set for a single token, applying user-level regional overrides (India/Pakistan, Greater China).
   *
   * @param {string} key - Normalized country token.
   * @returns {Array<string>} Allowed country labels for auditing.
   */
  const targetsForCountry = (key) => {
    if (parsedPrefs.groupIndiaPakistan && (key === 'india' || key === 'pakistan')) return ['India', 'Pakistan'];
    if (parsedPrefs.splitGreaterChina && key === 'china') return ['China'];
    return COUNTRY_HINT_TARGETS.get(key) || [];
  };

  // Country names stay artist-origin scoped ONLY when explicit language modifiers ("mix", "vocals") aren't present.
  if (coreCountryTokens.length && !hasExplicitLangWord) {
    if (COUNTRY_HINT_TARGETS.has(coreCountryName)) {
      return { mode: 'country', expectedCountries: [...targetsForCountry(coreCountryName)], expectedLanguages: [] };
    }
    if (coreCountryTokens.every((t) => COUNTRY_HINT_TARGETS.has(t))) {
      const cSet = new Set();
      for (const t of coreCountryTokens) {
        for (const c of targetsForCountry(t)) cSet.add(c);
      }
      return { mode: 'country', expectedCountries: [...cSet], expectedLanguages: [] };
    }
  }

  const coreLangTokens = tokens.filter((t) => !filler.has(t) && !langMod.has(t));
  if (coreLangTokens.length && coreLangTokens.every((t) => LANGUAGE_HINT_TARGETS.has(t))) {
    const lSet = new Set();
    for (const t of coreLangTokens) {
      for (const l of LANGUAGE_HINT_TARGETS.get(t)) lSet.add(l);
    }
    return { mode: 'language', expectedCountries: [], expectedLanguages: [...lSet] };
  }
  return { mode: 'none', expectedCountries: [], expectedLanguages: [] };
}

/**
 * Checks whether two sonic vibe families can coexist inside one playlist under active user preferences.
 *
 * @param {string} famA - First vibe family key.
 * @param {string} famB - Second vibe family key.
 * @param {object} [parsedPrefs={}] - Directive overrides from `parseSortingPreferences()`.
 * @returns {boolean} True when both families belong together without flagging a vibe clash.
 */
function isCompatibleFamily(famA, famB, parsedPrefs = {}) {
  if (famA === famB) return true;
  if (famA === 'cinematic_classical' && famB === 'instrumental') return true;
  if (parsedPrefs.oldEuropeanMode === 'together') {
    const euroRetro = new Set(['retro_euro', 'chanson_estrada']);
    if (euroRetro.has(famA) && euroRetro.has(famB)) return true;
  }
  return false;
}

/**
 * Audits an entire playlist for non-songs, duplicates, country mismatches, vocal-language mismatches, and vibe clashes.
 *
 * @param {Array<object>} [tracks=[]] - Array of normalized tracks.
 * @param {string} [playlistTitle=''] - Source playlist name used to infer regional country/language scope.
 * @param {string|{preferences?: string, userRequest?: string}} [prefOrOpts=''] - Saved user preferences text or `{ preferences, userRequest }`.
 * @returns {object} Detailed audit report `{ healthScore, summary, vibeClashes, languageMismatches, countryMismatches, nonSongs, duplicates, recommendedSplits, tracks, appliedPreferences }`.
 */
function auditPlaylist(tracks = [], playlistTitle = '', prefOrOpts = '') {
  const prefText = typeof prefOrOpts === 'string' ? prefOrOpts : (prefOrOpts?.preferences || '');
  const reqText = typeof prefOrOpts === 'string' ? '' : (prefOrOpts?.userRequest || '');
  const parsedPrefs = parseSortingPreferences(prefText, reqText);

  const classified = [];
  const classMap = new Map();
  const nonSongs = [];
  const duplicates = [];
  const seenKeys = new Map();

  for (const track of tracks) {
    const vid = track.videoId || track.id || '';
    const info = classifyTrack(track);
    classified.push({ track, info });
    classMap.set(vid, info);
    if (info.nonSongReason) {
      nonSongs.push({ videoId: vid, title: track.title, artist: track.artist || '', issue: info.nonSongReason });
      continue;
    }
    // Prefer exact ISRC code for duplicate matching when available; fall back to normalized artist::title key.
    const skey = track.isrc ? `isrc:${track.isrc}` : canonicalSongKey(track.artist, track.title);
    if (skey && seenKeys.has(skey)) {
      duplicates.push({ videoId: vid, duplicateOfVideoId: seenKeys.get(skey), title: track.title, artist: track.artist || '' });
    } else if (skey) {
      seenKeys.set(skey, vid);
    }
  }

  const actionable = classified.filter(({ info }) => !info.nonSongReason);
  const langCounts = new Map();
  for (const { info } of actionable) {
    if (info.language && info.language !== 'Instrumental' && info.language !== 'Unknown') {
      langCounts.set(info.language, (langCounts.get(info.language) || 0) + 1);
    }
  }
  const scope = resolvePlaylistScope(playlistTitle, parsedPrefs);
  const nonInstTotal = [...langCounts.values()].reduce((a, b) => a + b, 0);
  const sortedLangs = [...langCounts.entries()].sort((a, b) => b[1] - a[1]);
  const [domLang, domLangCount] = sortedLangs[0] || ['', 0];
  // Auto-detect an implicit regional playlist only when >=60% (and at least 4 tracks) share one non-English language.
  const dominantNonEnLang = domLang && domLang !== 'English' && nonInstTotal >= 4 && domLangCount / nonInstTotal >= 0.6;
  const isCountryPlaylist = scope.mode === 'country';
  const isLanguagePlaylist = scope.mode === 'language' || (!isCountryPlaylist && dominantNonEnLang);
  const isRegional = isCountryPlaylist || isLanguagePlaylist;
  const allowedLangs = new Set(scope.expectedLanguages.length ? scope.expectedLanguages : isLanguagePlaylist && domLang ? [domLang] : []);
  const allowedCountries = new Set(scope.expectedCountries);
  const languageMismatches = [];
  const countryMismatches = [];

  // Country rule: tracks in a country playlist follow artist country even if sung in English; language playlists follow vocal language.
  if (isCountryPlaylist && allowedCountries.size) {
    for (const { track, info } of actionable) {
      if (info.country && info.country !== 'Unknown' && !allowedCountries.has(info.country)) {
        countryMismatches.push({
          videoId: track.videoId || track.id || '',
          title: track.title,
          artist: track.artist || '',
          actualCountry: info.country,
          expectedCountries: [...allowedCountries],
        });
      }
    }
  } else if (parsedPrefs.strictLanguageMatch && isLanguagePlaylist && allowedLangs.size) {
    for (const { track, info } of actionable) {
      if (info.language && !['Instrumental', 'Unknown'].includes(info.language) && !allowedLangs.has(info.language)) {
        languageMismatches.push({
          videoId: track.videoId || track.id || '',
          title: track.title,
          artist: track.artist || '',
          actualLanguage: info.language,
          expectedLanguages: [...allowedLangs],
        });
      }
    }
  }

  /** Resolves the audit vibe family, unifying classic European genres when the user opted to group old European songs together. */
  const effectiveFamily = (track, info) =>
    parsedPrefs.oldEuropeanMode === 'together' && isOldEuropeanTrack(track, info)
      ? 'old_european_retro'
      : info.vibeFamily;

  const familyCounts = new Map();
  for (const { track, info } of actionable) {
    const fam = effectiveFamily(track, info);
    if (!fam || fam === 'pop' || fam === 'unknown') continue;
    familyCounts.set(fam, (familyCounts.get(fam) || 0) + 1);
  }
  const sortedFamilies = [...familyCounts.entries()].sort((a, b) => b[1] - a[1]);
  const [domFamily] = sortedFamilies[0] || ['', 0];
  const incompatibleFamilies = new Set(
    sortedFamilies
      .filter(([fam]) => !isCompatibleFamily(domFamily, fam, parsedPrefs))
      .map(([fam]) => fam)
  );

  const vibeClashes = [];
  // Regional playlists (France, Korea, etc.) and users opting to mix vibes skip sonic vibe clash penalties.
  if (!parsedPrefs.allowMixedVibes && !isRegional && domFamily && incompatibleFamilies.size && actionable.length >= 4) {
    for (const { track, info } of actionable) {
      const fam = effectiveFamily(track, info);
      if (incompatibleFamilies.has(fam)) {
        const bucket = GENRE_BUCKET_BY_GENRE.get(info.genre.toLowerCase());
        vibeClashes.push({
          videoId: track.videoId || track.id || '',
          title: track.title,
          artist: track.artist || '',
          genre: info.genre,
          vibeFamily: fam,
          dominantFamily: domFamily,
          suggestedPlaylist: parsedPrefs.oldEuropeanMode === 'together' && isOldEuropeanTrack(track, info)
            ? 'Old European Classics'
            : (bucket?.name || info.genre),
          issue: `${info.genre} (${fam}) clashes with dominant '${domFamily}' vibe`,
        });
      }
    }
  }

  const dupIds = new Set(duplicates.map((d) => d.videoId));
  const bucketGroups = new Map();
  const singletons = [];
  for (const { track, info } of actionable) {
    const vid = track.videoId || track.id || '';
    if (dupIds.has(vid)) continue;
    if (parsedPrefs.oldEuropeanMode === 'together' && isOldEuropeanTrack(track, info)) {
      if (!bucketGroups.has('old_european_classics')) {
        bucketGroups.set('old_european_classics', {
          slug: 'old_european_classics',
          name: 'Old European Classics',
          category: 'era',
          description: 'Classic European Chanson, Eurodisco, Estrada, and vintage standards grouped together per your preferences.',
          trackIds: [],
        });
      }
      bucketGroups.get('old_european_classics').trackIds.push(vid);
      continue;
    }
    const bucket = GENRE_BUCKET_BY_GENRE.get(info.genre.toLowerCase());
    if (bucket) {
      if (!bucketGroups.has(bucket.slug)) bucketGroups.set(bucket.slug, { ...bucket, trackIds: [] });
      bucketGroups.get(bucket.slug).trackIds.push(vid);
    } else {
      singletons.push(vid);
    }
  }

  const recommendedSplits = [];
  if (bucketGroups.size > 1 || vibeClashes.length > 0) {
    for (const grp of bucketGroups.values()) {
      // Only suggest splits with at least 2 tracks so isolated singletons don't create 1-song playlists.
      if (grp.trackIds.length >= 2) {
        recommendedSplits.push({
          name: grp.name,
          category: grp.category,
          description: grp.description,
          trackIds: grp.trackIds,
          reason: `Cohesive ${grp.name} cluster (${grp.trackIds.length} tracks) separated cleanly by your sorting rules.`,
        });
      }
    }
  }

  // Weighted health deductions (capped at 100): non-songs (-8), language/country (-6), vibe clash (-5), duplicate (-4).
  const penalty = Math.min(
    100,
    nonSongs.length * 8 +
      languageMismatches.length * 6 +
      countryMismatches.length * 6 +
      vibeClashes.length * 5 +
      duplicates.length * 4
  );
  const totalIssues = nonSongs.length + languageMismatches.length + countryMismatches.length + vibeClashes.length + duplicates.length;
  return {
    title: playlistTitle || 'Playlist',
    totalTracks: tracks.length,
    healthScore: Math.max(0, 100 - penalty),
    summary: {
      totalTracks: tracks.length,
      cleanTracks: actionable.length - duplicates.length - vibeClashes.length - languageMismatches.length - countryMismatches.length,
      distinctVibeFamilies: sortedFamilies.length,
      dominantVibeFamily: domFamily || (isCountryPlaylist ? 'country_artist' : isRegional ? 'regional_language' : 'mixed'),
      vibeClashesCount: vibeClashes.length,
      languageMismatchesCount: languageMismatches.length,
      countryMismatchesCount: countryMismatches.length,
      nonSongsCount: nonSongs.length,
      duplicatesCount: duplicates.length,
      needsClean: totalIssues > 0,
      needsSplit: recommendedSplits.length > 1,
    },
    appliedPreferences: {
      hasSavedPreferences: parsedPrefs.hasSavedPreferences,
      oldEuropeanMode: parsedPrefs.oldEuropeanMode,
      rules: parsedPrefs.appliedRules,
    },
    vibeClashes,
    languageMismatches,
    countryMismatches,
    nonSongs,
    duplicates,
    recommendedSplits,
    isolatedCount: singletons.length,
    tracks: [...classMap.values()],
  };
}

// ─────────────────────────────────────────────
// Zero-key smart splitter & Hybrid AI plan validator
// ─────────────────────────────────────────────

/**
 * Generates coherent playlist suggestions completely offline (0 AI keys) from audit buckets and vocal-language clusters,
 * honoring saved user preferences from the database as well as per-run request hints.
 *
 * @param {Array<object>} [tracks=[]] - Input playlist tracks.
 * @param {string} [userRequest=''] - Optional request hint (`"language"`, `"country"`, etc.).
 * @param {string} [playlistTitle=''] - Original playlist name.
 * @param {{preferences?: string}} [options={}] - Saved per-user preferences passed from Postgres/session.
 * @returns {object} Structured sorting plan matching Hybrid AI output format (`tracks`, `playlists`, `reviewNotes`, `audit`, `appliedPreferences`).
 */
function buildSmartPlaylistPlan(tracks = [], userRequest = '', playlistTitle = '', options = {}) {
  const savedPrefs = options?.preferences || '';
  const parsedPrefs = parseSortingPreferences(savedPrefs, userRequest);
  const req = String(userRequest || '').toLowerCase();
  const preferLang =
    parsedPrefs.separateLanguages === false
      ? false
      : parsedPrefs.separateLanguages === true || /\b(?:language|country|region|separate\s+lang)\b/.test(req) || tracks.length >= 20;
  const audit = auditPlaylist(tracks, playlistTitle, { preferences: savedPrefs, userRequest });
  const classById = new Map(audit.tracks.map((t) => [t.videoId, t]));
  const duplicateIds = new Set(audit.duplicates.map((d) => d.videoId));
  const reviewNotes = [
    ...audit.nonSongs.map((n) => ({ videoId: n.videoId, reason: `Non-song quarantined (${n.issue}) — excluded from cohesive playlists.` })),
    ...audit.duplicates.map((d) => ({ videoId: d.videoId, reason: `Duplicate of another upload (${d.duplicateOfVideoId}) — skipped to prevent repeats.` })),
    ...audit.languageMismatches.map((l) => ({ videoId: l.videoId, reason: `Language mismatch: ${l.actualLanguage} inside expected ${l.expectedLanguages.join('/')}.` })),
    ...audit.countryMismatches.map((c) => ({ videoId: c.videoId, reason: `Country mismatch: ${c.actualCountry} inside expected ${c.expectedCountries.join('/')}.` })),
  ];

  const vibeBuckets = new Map();
  const langBuckets = new Map();
  for (const track of tracks) {
    const vid = track.videoId || track.id || '';
    const info = classById.get(vid);
    if (!info || info.nonSongReason || duplicateIds.has(vid)) continue;
    if (parsedPrefs.oldEuropeanMode === 'together' && isOldEuropeanTrack(track, info)) {
      if (!vibeBuckets.has('old_european_classics')) {
        vibeBuckets.set('old_european_classics', {
          slug: 'old_european_classics',
          name: 'Old European Classics',
          category: 'era',
          description: 'Classic European Chanson, Eurodisco, Estrada, and vintage standards grouped together per your preferences.',
          trackIds: [],
        });
      }
      vibeBuckets.get('old_european_classics').trackIds.push(vid);
    } else {
      const bucket = GENRE_BUCKET_BY_GENRE.get(info.genre.toLowerCase());
      if (bucket) {
        if (!vibeBuckets.has(bucket.slug)) vibeBuckets.set(bucket.slug, { ...bucket, trackIds: [] });
        vibeBuckets.get(bucket.slug).trackIds.push(vid);
      }
    }
    if (preferLang && info.language && !['English', 'Instrumental', 'Unknown'].includes(info.language)) {
      const slug = `lang_${info.language.toLowerCase()}`;
      if (!langBuckets.has(slug)) {
        langBuckets.set(slug, {
          name: `${info.language} Mix`,
          category: 'language',
          description: `Verified ${info.language} vocal tracks.`,
          reason: `Grouped ${info.language} tracks separately so regional music stays cohesive.`,
          confidence: 'medium',
          trackIds: [],
        });
      }
      langBuckets.get(slug).trackIds.push(vid);
    }
  }

  const playlists = [];
  // Require at least 3 tracks per cluster on larger playlists (>=25 songs) to prevent tiny micro-playlists.
  const minCluster = tracks.length >= 25 ? 3 : 2;
  for (const grp of [...vibeBuckets.values()].sort((a, b) => b.trackIds.length - a.trackIds.length)) {
    if (grp.trackIds.length >= minCluster) {
      playlists.push({
        name: grp.name,
        category: grp.category,
        description: grp.description,
        reason: grp.slug === 'old_european_classics'
          ? `Grouped ${grp.trackIds.length} classic European tracks together per your saved preference.`
          : `Cohesive ${grp.name} cluster (${grp.trackIds.length} tracks) separated by sonic vibe family.`,
        confidence: 'high',
        trackIds: grp.trackIds,
      });
    }
  }
  for (const grp of [...langBuckets.values()].sort((a, b) => b.trackIds.length - a.trackIds.length)) {
    if (grp.trackIds.length >= 3) playlists.push(grp);
  }

  const groupedSet = new Set(playlists.flatMap((p) => p.trackIds));
  for (const track of tracks) {
    const vid = track.videoId || track.id || '';
    const info = classById.get(vid);
    if (info && !info.nonSongReason && !duplicateIds.has(vid) && !groupedSet.has(vid)) {
      reviewNotes.push({
        videoId: vid,
        reason: `Kept unassigned as an isolated singleton (${info.genre}, ${info.language}) instead of forcing a vibe clash.`,
      });
    }
  }

  const capped = playlists.slice(0, 24);
  return {
    summary: `Built-in Smart Engine analyzed ${tracks.length} tracks: ${capped.length} cohesive playlist(s), ${audit.vibeClashes.length} vibe clash(es) flagged, ${audit.nonSongs.length} non-song(s) & ${audit.duplicates.length} duplicate(s) quarantined.`,
    analyzed: tracks.length,
    batchCount: 0,
    engine: 'built-in-rules',
    appliedPreferences: audit.appliedPreferences,
    audit,
    tracks: audit.tracks,
    playlists: capped,
    reviewNotes,
  };
}

/**
 * Post-validates LLM-generated tags and playlist proposals against taxonomy, duplicate, non-song, and vibe-separation rules,
 * respecting explicit per-user preferences so guardrails do not override deliberate user choices.
 *
 * @param {object} rawPlan - Merged LLM output from `ai-provider.js`.
 * @param {Array<object>} sourceTracks - Original playlist track list.
 * @param {string} [playlistTitle=''] - Original source playlist title.
 * @param {{preferences?: string, userRequest?: string}} [options={}] - User preferences & prompt context.
 * @returns {object} Guardrail-verified plan with final `audit` report and `appliedPreferences` attached.
 */
function validateAndEnrichPlan(rawPlan, sourceTracks, playlistTitle = '', options = {}) {
  const prefOpts = { preferences: options?.preferences || '', userRequest: options?.userRequest || '' };
  const parsedPrefs = parseSortingPreferences(prefOpts.preferences, prefOpts.userRequest);
  const trackById = new Map(sourceTracks.map((t) => [t.videoId || t.id || '', t]));
  const reviewNotes = [...(rawPlan.reviewNotes || [])];
  const enrichedTracks = (rawPlan.tracks || []).map((t) => {
    const src = trackById.get(t.videoId) || {};
    const genre = normalizeGenre(t.genre);
    const country = !t.country || t.country === 'Unknown' || isBroadCountry(t.country) ? 'Unknown' : t.country;
    const ns = detectNonSong(src);
    if (ns && !reviewNotes.some((r) => r.videoId === t.videoId)) {
      reviewNotes.push({ videoId: t.videoId, reason: `Non-song quarantined (${ns}).` });
    }
    return { ...t, genre, country };
  });
  // Map track classifications by videoId once (`O(1)` lookup inside loops instead of `O(N)` `.find()`).
  const enrichedById = new Map(enrichedTracks.map((x) => [x.videoId, x]));

  // Enforce vibe-family separation & deduplication inside every AI-suggested playlist (while respecting user overrides)
  const cleanPlaylists = [];
  for (const pl of rawPlan.playlists || []) {
    const items = (pl.trackIds || []).map((id) => trackById.get(id)).filter(Boolean);
    const plAudit = auditPlaylist(
      items.map((item) => {
        const tag = enrichedById.get(item.videoId || item.id);
        return tag ? { ...item, ...tag } : item;
      }),
      pl.name,
      prefOpts
    );
    const dupSet = new Set(plAudit.duplicates.map((d) => d.videoId));
    const nsSet = new Set(plAudit.nonSongs.map((n) => n.videoId));
    const filteredIds = (pl.trackIds || []).filter((id) => !dupSet.has(id) && !nsSet.has(id));
    if (!filteredIds.length) continue;

    // Auto-split incompatible vibe catch-alls unless the user's own preferences explicitly allowed mixed vibes.
    if (!parsedPrefs.allowMixedVibes && plAudit.vibeClashes.length > 0 && plAudit.recommendedSplits.length > 1) {
      for (const split of plAudit.recommendedSplits) {
        cleanPlaylists.push({
          name: split.name,
          category: split.category,
          description: split.description,
          reason: `Auto-split from '${pl.name}' to resolve ${plAudit.vibeClashes.length} vibe clash(es).`,
          confidence: 'high',
          trackIds: split.trackIds,
        });
      }
      continue;
    }
    cleanPlaylists.push({ ...pl, trackIds: filteredIds });
  }

  const mergedAudit = auditPlaylist(
    sourceTracks.map((item) => {
      const tag = enrichedById.get(item.videoId || item.id);
      return tag ? { ...item, ...tag } : item;
    }),
    playlistTitle,
    prefOpts
  );
  return {
    ...rawPlan,
    appliedPreferences: mergedAudit.appliedPreferences,
    tracks: enrichedTracks,
    playlists: cleanPlaylists.slice(0, 24),
    reviewNotes,
    audit: mergedAudit,
  };
}

module.exports = {
  taxonomy,
  normalizeGenre,
  isBroadCountry,
  vibeFamilyForGenre,
  cleanAlnum,
  canonicalSongKey,
  detectScriptLanguage,
  detectNonSong,
  classifyTrack,
  parseSortingPreferences,
  auditPlaylist,
  buildSmartPlaylistPlan,
  validateAndEnrichPlan,
};
