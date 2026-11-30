const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getAIStatus, buildPlaylistPlan } = require('./ai-provider');
const { auditPlaylist, classifyTrack } = require('./smart-sorter');
const { defaultStore: supabase, createSupabaseStore } = require('./supabase-store');
const {
  DEFAULT_QUOTA_BUDGET,
  DEFAULT_RATE_PER_WINDOW,
  buildNotice,
  createCatalogResolver,
  createFreeCatalog,
  createMatchCache,
  createSpotifyGate,
  dedupeTracks,
  decorateTrack,
  estimateMigrationCost,
  newMigrationId,
  optionalMarket,
  planBudgetChunk,
  publicMigrationView,
  reattachMigrationJobs,
  migrationVisible,
  runMigration,
  trackIdentity,
} = require('./spotify-quota');
const {
  parseDurationMs,
  formatDuration,
  normalizeIsrc,
  extractSpotifyUri,
  extractAppleUri,
  cleanSearchInputs,
  normalize,
  textSimilarity,
  scoreCandidate,
  score,
  parseImportedFiles,
  tracksToCsv,
} = require('./catalog-utils');

loadEnv();
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const BASE = process.env.APP_BASE_URL || `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
const PUBLIC = __dirname;
const sessions = new Map();
let appleDeveloperTokenCache = null;
function positiveInt(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, Math.floor(n));
}
function getSpotifyClientId(session) {
  return String(session?.spotifyClientId || process.env.SPOTIFY_CLIENT_ID || '').trim();
}
function spotifyClientKey(session) {
  return getSpotifyClientId(session) || '__default__';
}
function maskClientId(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  if (s.length <= 8) return s;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}
const SPOTIFY_CACHE_PATH = path.join(__dirname, 'spotify-search-cache.json');
const QUOTA_STATE_PATH = path.join(__dirname, 'spotify-quota-state.json');
const MIGRATION_JOBS_PATH = path.join(__dirname, 'migration-jobs.json');
const persistentSpotifyCache = loadSpotifyCache();
let cacheFlushTimer = null;
function loadSpotifyCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(SPOTIFY_CACHE_PATH, 'utf8'));
    if (raw && typeof raw === 'object') return new Map(Object.entries(raw));
  } catch {}
  return new Map();
}
function scheduleSpotifyCacheFlush() {
  if (cacheFlushTimer) return;
  cacheFlushTimer = setTimeout(() => {
    cacheFlushTimer = null;
    try { fs.writeFileSync(SPOTIFY_CACHE_PATH, JSON.stringify(Object.fromEntries(persistentSpotifyCache)), 'utf8'); } catch {}
  }, 400);
  if (cacheFlushTimer.unref) cacheFlushTimer.unref();
}
function readJsonFile(file, fallback) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : fallback;
  } catch {
    return fallback;
  }
}
const spotifyGate = createSpotifyGate({
  maxPerWindow: positiveInt(process.env.SPOTIFY_RATE_PER_WINDOW, DEFAULT_RATE_PER_WINDOW, 500),
  budget: positiveInt(process.env.SPOTIFY_QUOTA_BUDGET, DEFAULT_QUOTA_BUDGET, 100000),
  budgetWindowMs: positiveInt(process.env.SPOTIFY_BUDGET_WINDOW_HOURS, 24, 24 * 30) * 60 * 60 * 1000,
  onChange: () => scheduleQuotaFlush(),
});
spotifyGate.importPersisted(readJsonFile(QUOTA_STATE_PATH, { clients: {} }));
let quotaFlushTimer = null;
function scheduleQuotaFlush() {
  if (quotaFlushTimer) return;
  quotaFlushTimer = setTimeout(() => {
    quotaFlushTimer = null;
    try { fs.writeFileSync(QUOTA_STATE_PATH, JSON.stringify(spotifyGate.exportPersisted())); } catch {}
    const clientId = process.env.SPOTIFY_CLIENT_ID || '__default__';
    const snap = spotifyGate.snapshot(clientId);
    if (snap.quotaResetAt || snap.callsUsed) void supabase.saveQuotaReset(clientId, snap.quotaResetAt, snap);
  }, 400);
  if (quotaFlushTimer.unref) quotaFlushTimer.unref();
}
const matchCache = createMatchCache({
  memory: persistentSpotifyCache,
  loadRemote: (key) => supabase.getCachedEntry(key),
  saveRemote: (key, kind, entry, meta) => supabase.upsertCacheEntry(key, kind, entry, meta),
  onLocalWrite: scheduleSpotifyCacheFlush,
});
const freeCatalog = createFreeCatalog({ cache: matchCache });
const migrationJobs = new Map();
const jobTimers = new Map();
let jobFlushTimer = null;
function scheduleJobFlush() {
  if (jobFlushTimer) return;
  jobFlushTimer = setTimeout(() => {
    jobFlushTimer = null;
    const jobs = [...migrationJobs.values()].map((job) => {
      const { lock, ...rest } = job;
      return rest;
    });
    try { fs.writeFileSync(MIGRATION_JOBS_PATH, JSON.stringify({ jobs })); } catch {}
  }, 300);
  if (jobFlushTimer.unref) jobFlushTimer.unref();
}
function loadMigrationJobs() {
  const saved = readJsonFile(MIGRATION_JOBS_PATH, { jobs: [] });
  for (const job of saved.jobs || []) {
    if (!job?.id || migrationJobs.has(job.id)) continue;
    if (job.status === 'running') {
      job.status = 'paused';
      job.pauseReason = 'restart';
      job.pausedUntilMs = job.pausedUntilMs > Date.now() ? job.pausedUntilMs : 0;
      job.notice = buildNotice(job);
    }
    delete job.lock;
    migrationJobs.set(job.id, job);
  }
}
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml' };

function loadEnv() {
  try {
    for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (match && !match[2].startsWith('#') && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch {}
}
function random(size=32) { return crypto.randomBytes(size).toString('base64url'); }
function parseCookies(header='') { return Object.fromEntries(header.split(';').map(x=>x.trim().split(/=(.*)/s).slice(0,2)).filter(x=>x[0])); }
function getSession(req,res) {
  const cookies=parseCookies(req.headers.cookie); let id=cookies.migrate_sid;
  const validIncoming=typeof id==='string'&&/^[A-Za-z0-9_-]{24,64}$/.test(id);
  const isHttps=BASE.startsWith('https://')||req.headers['x-forwarded-proto']==='https';
  if(!validIncoming) { id=random(24); res.setHeader('Set-Cookie',`migrate_sid=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${isHttps?'; Secure':''}`); }
  if(!sessions.has(id)) { sessions.set(id,{id,oauth:{},tokens:{},checkpoints:new Map()}); }
  const session=sessions.get(id); session.id=id; session.checkpoints||=new Map(); session.lastSeen=Date.now(); return session;
}
function send(res,status,data,headers={}) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data)); }
function redirect(res,url) { res.writeHead(302,{Location:url,'Cache-Control':'no-store'});res.end(); }
async function bodyJson(req, maxBytes = 1e6) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBytes) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}
function recordTransferTx(session, tx) {
  session.transferHistory ||= [];
  const item = { txId: random(8), timestamp: new Date().toISOString(), rolledBack: false, ...tx };
  session.transferHistory.unshift(item);
  if (session.transferHistory.length > 100) session.transferHistory.length = 100;
  void supabase.recordTransfer(session.id, item);
  return item;
}
async function jsonFetch(url, options = {}) {
  const { spotifyClientId, priority, ...fetchOptions } = options;
  const isSpotify = String(url).startsWith('https://api.spotify.com/');
  if (isSpotify) {
    const clientId = spotifyClientId || '__default__';
    try {
      return await spotifyGate.request({
        clientId,
        url: String(url),
        priority: priority || (fetchOptions.method && fetchOptions.method !== 'GET' ? 'high' : 'low'),
        init: fetchOptions,
      });
    } catch (error) {
      if (error?.kind === 'quota' || error?.reason === 'QUOTA_EXCEEDED') {
        const snap = spotifyGate.snapshot(clientId);
        void supabase.saveQuotaReset(clientId, snap.quotaResetAt, snap);
        scheduleQuotaFlush();
      }
      throw error;
    }
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await fetch(url, fetchOptions);
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
    if (response.ok) return data;
    const retryAfter = Number(response.headers.get('Retry-After'));
    const err = new Error(data.error?.message || data.errors?.[0]?.detail || data.error_description || data.message || `Provider returned ${response.status}`);
    err.status = response.status;
    err.reason = data.error?.reason || data.reason || null;
    err.retryAfter = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null;
    if (response.status !== 429 || attempt === 5) throw err;
    const waitMs = err.retryAfter ? Math.min(600000, err.retryAfter * 1000) : Math.min(300000, 15000 * 2 ** attempt);
    if (waitMs > 15000) throw err;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new Error('Provider retry limit reached.');
}
function appleConfig() { const keyPath=process.env.APPLE_PRIVATE_KEY_PATH?path.resolve(__dirname,process.env.APPLE_PRIVATE_KEY_PATH):'';return {teamId:process.env.APPLE_TEAM_ID,keyId:process.env.APPLE_KEY_ID,keyPath,storefront:(process.env.APPLE_STOREFRONT||'us').trim().toLowerCase()}; }
function appleConfigured() { const config=appleConfig();return Boolean(config.teamId&&config.keyId&&config.keyPath&&fs.existsSync(config.keyPath)); }
function qqConfigured() { return Boolean(process.env.QQMUSIC_API_KEY); }
function appleDeveloperToken() {
  if(!appleConfigured())throw new Error('Configure APPLE_TEAM_ID, APPLE_KEY_ID, and APPLE_PRIVATE_KEY_PATH in .env first.');
  const now=Math.floor(Date.now()/1000);if(appleDeveloperTokenCache&&appleDeveloperTokenCache.expiresAt>now+600)return appleDeveloperTokenCache.token;
  const config=appleConfig();const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');const header=encode({alg:'ES256',kid:config.keyId,typ:'JWT'});const claims=encode({iss:config.teamId,iat:now,exp:now+60*60*24*180});const unsigned=`${header}.${claims}`;const privateKey=fs.readFileSync(config.keyPath);const signature=crypto.sign('sha256',Buffer.from(unsigned),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');const token=`${unsigned}.${signature}`;appleDeveloperTokenCache={token,expiresAt:now+60*60*24*180};return token;
}
async function appleApi(session,endpoint,options={},needsUser=false) {
  const headers={Authorization:`Bearer ${appleDeveloperToken()}`,...options.headers};
  if(needsUser){const token=session.tokens.apple?.userToken;if(!token)throw new Error('Connect Apple Music to continue.');headers['Music-User-Token']=token;}
  return jsonFetch(`https://api.music.apple.com${endpoint}`,{...options,headers});
}
function requireProvider(name, session=null) { if(name==='spotify'&& !getSpotifyClientId(session))throw new Error('Add SPOTIFY_CLIENT_ID in .env or enter your own Spotify Client ID in the app first.');if(name==='google'&&(!process.env.GOOGLE_CLIENT_ID||!process.env.GOOGLE_CLIENT_SECRET))throw new Error('Add Google OAuth credentials to .env first.');if(name==='apple'&&!appleConfigured())throw new Error('Configure Apple Music developer credentials in .env first.'); }
function safeRedirect(uri, fallback) { return uri || fallback; }
function tokenValid(token) { return token&&token.accessToken&&token.expiresAt>Date.now()+30000; }
async function refreshSpotify(session) {
  const t=session.tokens.spotify;if(tokenValid(t))return t.accessToken;
  const clientId=getSpotifyClientId(session);
  if(t?.refreshToken&&clientId){const data=await jsonFetch('https://accounts.spotify.com/api/token',{method:'POST',spotifyClientId:clientId,headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:t.refreshToken,client_id:clientId})});t.accessToken=data.access_token;t.expiresAt=Date.now()+data.expires_in*1000;if(data.refresh_token)t.refreshToken=data.refresh_token;return t.accessToken;}
  const error=new Error('Connect Spotify to continue.');error.status=401;error.code='AUTH_REQUIRED';throw error;
}
async function refreshGoogle(session) {
  const t=session.tokens.google;if(tokenValid(t))return t.accessToken;
  if(t?.refreshToken){const data=await jsonFetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:t.refreshToken,client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET})});t.accessToken=data.access_token;t.expiresAt=Date.now()+data.expires_in*1000;return t.accessToken;}
  const error=new Error('Connect YouTube to continue.');error.status=401;error.code='AUTH_REQUIRED';throw error;
}
async function spotifyApi(session, endpoint, options = {}) {
  const token = await refreshSpotify(session);
  const method = options.method || 'GET';
  const priority = options.priority || (method === 'GET' ? 'low' : 'high');
  return jsonFetch(`https://api.spotify.com/v1${endpoint}`, {
    ...options,
    method,
    priority,
    spotifyClientId: spotifyClientKey(session),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...options.headers },
  });
}
async function googleApi(session,endpoint,params={}) { const token=await refreshGoogle(session);const url=new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);for(const [k,v] of Object.entries(params))if(v!==undefined&&v!==null)url.searchParams.set(k,String(v));return jsonFetch(url,{headers:{Authorization:`Bearer ${token}`}}); }
async function youtubePlaylistItems(session,playlistId) {
  const items=[];let pageToken;
  do {const data=await googleApi(session,'playlistItems',{part:'snippet,contentDetails',playlistId,maxResults:50,pageToken});for(const item of data.items||[]){const title=item.snippet?.title;if(!title||title==='Deleted video'||title==='Private video')continue;const videoId=item.contentDetails?.videoId||item.id;items.push({id:videoId,videoId,title,artist:item.snippet?.videoOwnerChannelTitle||'',position:item.snippet?.position??items.length});}pageToken=data.nextPageToken;} while(pageToken&&items.length<10000);
  return items;
}
async function listSpotifyPlaylists(session, { forceRefresh = false } = {}) {
  const cached = session.spotifyPlaylistsCache;
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.items;
  }
  const out = [];
  let nextPath = '/me/playlists?limit=50';
  while (nextPath && out.length < 1000) {
    const data = await spotifyApi(session, nextPath);
    for (const p of data.items || []) {
      out.push({
        id: p.id,
        title: p.name || 'Untitled playlist',
        description: p.description || '',
        count: p.items?.total ?? p.tracks?.total ?? 0,
        privacy: p.public ? 'public' : 'private',
        ownerId: p.owner?.id || '',
        image: p.images?.[0]?.url || '',
        url: p.external_urls?.spotify || null,
        source: 'spotify',
      });
    }
    nextPath = data.next ? data.next.replace('https://api.spotify.com/v1', '') : null;
  }
  session.spotifyPlaylistsCache = { items: out, expiresAt: Date.now() + 60000 };
  return out;
}
async function spotifyPlaylistItems(session, playlistId) {
  const out = [];
  let nextPath = `/playlists/${encodeURIComponent(playlistId)}/items?limit=100`;
  while (nextPath && out.length < 10000) {
    const data = await spotifyApi(session, nextPath);
    for (const entry of data.items || []) {
      const track = entry.item || entry.track;
      if (!track || !track.name || track.is_local) continue;
      const vid = track.id || track.uri || `sp_${out.length + 1}`;
      out.push({
        id: vid,
        videoId: vid,
        uri: track.uri || (track.id ? `spotify:track:${track.id}` : ''),
        title: track.name,
        artist: (track.artists || []).map((a) => a.name).join(', '),
        album: track.album?.name || '',
        durationMs: track.duration_ms || null,
        duration: formatDuration(track.duration_ms),
        isrc: normalizeIsrc(track.external_ids?.isrc),
        position: out.length,
      });
    }
    nextPath = data.next ? data.next.replace('https://api.spotify.com/v1', '') : null;
  }
  return out;
}
async function deezerEnrichTrack(source) {
  const found = await freeCatalog.enrich(source);
  if (!found?.isrc) return null;
  return { isrc: found.isrc, durationMs: found.durationMs || null, source: found.source || 'deezer', fromCache: found.source === 'source' };
}
async function buildExistingSpotifyTargetIndex(session, playlistTitle) {
  const name = String(playlistTitle || '').trim().toLowerCase();
  if (!name || !session.tokens.spotify) return null;
  try {
    const owned = await listSpotifyPlaylists(session);
    const myId = session.accounts?.spotifyUserId;
    const existing = owned.find(
      (p) => p.title.trim().toLowerCase() === name && (!myId || !p.ownerId || p.ownerId === myId)
    );
    if (!existing) return null;
    const items = await spotifyPlaylistItems(session, existing.id);
    const byIsrc = new Map();
    const byKey = new Map();
    const list = [];
    for (const item of items) {
      if (!item.uri) continue;
      const cand = {
        id: item.id,
        uri: item.uri,
        title: item.title,
        artist: item.artist,
        album: item.album || '',
        durationMs: item.durationMs || null,
        duration: item.duration || formatDuration(item.durationMs),
        isrc: item.isrc || '',
        url: item.id ? `https://open.spotify.com/track/${item.id}` : null,
      };
      list.push(cand);
      if (cand.isrc && !byIsrc.has(cand.isrc)) byIsrc.set(cand.isrc, cand);
      const key = `${normalize(cand.title)}|${normalize(cand.artist)}`;
      if (!byKey.has(key)) byKey.set(key, cand);
    }
    return {
      playlistId: existing.id,
      findMatch(track) {
        const cleaned = cleanSearchInputs(track);
        if (cleaned.isrc && byIsrc.has(cleaned.isrc)) return byIsrc.get(cleaned.isrc);
        const exactKey = `${normalize(cleaned.title)}|${normalize(cleaned.artist)}`;
        if (byKey.has(exactKey)) return byKey.get(exactKey);
        const normTitle = normalize(cleaned.title);
        if (!normTitle) return null;
        for (const cand of list) {
          if (scoreCandidate(cleaned, cand).score >= 90) return cand;
        }
        return null;
      },
    };
  } catch {
    return null;
  }
}
function spotifyMarket(session) {
  return optionalMarket(session?.accounts?.spotifyMarket || process.env.SPOTIFY_MARKET);
}
function catalogResolverFor(session) {
  const clientId = spotifyClientKey(session);
  const market = spotifyMarket(session);
  return createCatalogResolver({
    cache: matchCache,
    freeCatalog,
    clientId,
    market,
    spotifyRequest: ({ query, market: asked }) => {
      const marketQuery = optionalMarket(asked) ? `&market=${optionalMarket(asked)}` : '';
      return spotifyApi(session, `/search?q=${encodeURIComponent(query)}&type=track&limit=5${marketQuery}`, { priority: 'low' });
    },
  });
}
async function appleSearch(session,source) {
  const storefront=session.accounts?.appleStorefront||appleConfig().storefront;
  const cleaned=cleanSearchInputs(source);
  const directApple=extractAppleUri(source.uri||source.videoId||source.id||cleaned.uri);
  if(directApple){
    const id=directApple.slice('apple:song:'.length);
    const durMs=parseDurationMs(source.durationMs??source.duration);
    return [{id,uri:directApple,title:source.title||cleaned.title,artist:source.artist||cleaned.artist,album:source.album||'',durationMs:durMs,duration:source.duration||formatDuration(durMs),isrc:normalizeIsrc(source.isrc),url:null}];
  }
  let songs=[];
  if(cleaned.isrc){
    const byIsrc=await appleApi(session,`/v1/catalog/${encodeURIComponent(storefront)}/songs?filter[isrc]=${encodeURIComponent(cleaned.isrc)}`).catch(()=>null);
    songs=byIsrc?.data||[];
  }
  if(!songs.length){
    const term=[cleaned.title,cleaned.artist].filter(Boolean).join(' ');
    const query=new URLSearchParams({term,types:'songs',limit:'5'});
    const data=await appleApi(session,`/v1/catalog/${encodeURIComponent(storefront)}/search?${query}`);
    songs=data.results?.songs?.data||[];
  }
  return songs.map(song=>({
    id:song.id,
    uri:`apple:song:${song.id}`,
    title:song.attributes?.name||'Unknown title',
    artist:song.attributes?.artistName||'Unknown artist',
    album:song.attributes?.albumName||'',
    durationMs:song.attributes?.durationInMillis||null,
    duration:formatDuration(song.attributes?.durationInMillis),
    isrc:normalizeIsrc(song.attributes?.isrc),
    url:song.attributes?.url||null,
  }));
}
function saveImportedPlaylist(session,source,title,tracks) {
  session.importedPlaylists ||= new Map();
  const limit=source==='file'?2000:500;
  const playlistId=`${source}-${random(9)}`;
  const normalized=tracks.slice(0,limit).map((track,index)=>{
    const durMs=parseDurationMs(track.durationMs??track.duration);
    return {
      id:track.videoId||track.id||`${source}_${index+1}`,
      videoId:track.videoId||track.id||`${source}_${index+1}`,
      uri:track.uri||'',
      title:String(track.title||'').slice(0,300),
      artist:String(track.artist||'').slice(0,200),
      album:String(track.album||'').slice(0,200),
      duration:track.duration||formatDuration(durMs),
      durationMs:durMs,
      isrc:normalizeIsrc(track.isrc),
      genre:String(track.genre||'').slice(0,80),
      emotion:String(track.emotion||'').slice(0,60),
      language:String(track.language||'').slice(0,60),
      country:String(track.country||'').slice(0,80),
      position:index,
    };
  }).filter(track=>track.title);
  session.importedPlaylists.set(playlistId,{source,title,tracks:normalized});
  const privacy=source==='qq'?'QQ Music':source==='file'?'Local file':'Imported';
  return {id:playlistId,title,count:normalized.length,privacy,source};
}
function getSourcePlaylist(session,source,playlistId) {
  if(source==='youtube')return youtubePlaylistItems(session,playlistId);
  if(source==='spotify')return spotifyPlaylistItems(session,playlistId);
  const saved=session.importedPlaylists?.get(playlistId);
  if(!saved||saved.source!==source)throw new Error('Import this playlist again before continuing.');
  return Promise.resolve(saved.tracks);
}
function parseQqPlaylistId(value) {
  let raw=String(value||'').trim();if(!raw)return null;try{const url=new URL(raw);const pathMatch=url.pathname.match(/\/playlist\/(\d+)/i);const queryId=url.searchParams.get('dissId')||url.searchParams.get('dissid')||url.searchParams.get('id');return (pathMatch?.[1]||queryId||'').match(/^\d{1,24}$/)?.[0]||null;}catch{return raw.match(/^\d{1,24}$/)?.[0]||null;}
}
async function fetchQqPlaylist(dissId) {
  if(!qqConfigured())throw new Error('Set QQMUSIC_API_KEY in .env using a key from Tencent Music’s official QQ Music skills page.');const tracks=[];let page=0,hasMore=true,title='QQ Music playlist';
  while(hasMore&&tracks.length<500){const data=await jsonFetch('https://a.y.qq.com/playlists/detail',{method:'POST',headers:{Authorization:`Bearer ${process.env.QQMUSIC_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({params:{dissId,page},comm:{skill_version:'0.0.3'}}),signal:AbortSignal.timeout(30000)});if((data.ret&&Number(data.ret)!==0)||(data.sub_ret&&Number(data.sub_ret)!==0))throw new Error(data.msg||'QQ Music could not read this playlist.');title=data.dissName||title;tracks.push(...(data.trackList||[]).map((track,index)=>({title:track.songName,artist:track.singerName,videoId:`qq_${track.songMid||'song'}_${page*1000+index}`})));hasMore=Boolean(data.hasMore);if(hasMore&&tracks.length<500){page+=1;await new Promise(resolve=>setTimeout(resolve,350));}}
  return {title,tracks:tracks.slice(0,500)};
}
function parseManualTrackList(text) {
  const lines=String(text||'').slice(0,200000).split(/\r?\n/).map(line=>line.trim()).filter(Boolean).filter(line=>!line.startsWith('#'));let rows=[];
  if(lines.length>1&&/[\t,]/.test(lines[0])){const delimiter=lines[0].includes('\t')?'\t':',';const parseLine=line=>{const values=[];let field='',quoted=false;for(let i=0;i<line.length;i++){const char=line[i];if(char==='"'&&line[i+1]==='"'&&quoted){field+='"';i++;}else if(char==='"')quoted=!quoted;else if(char===delimiter&&!quoted){values.push(field.trim());field='';}else field+=char;}values.push(field.trim());return values;};const header=parseLine(lines[0]).map(value=>value.toLowerCase());const titleIndex=header.findIndex(value=>['title','track','track name','song','song name','name'].includes(value));const artistIndex=header.findIndex(value=>['artist','artists','artist name','singer'].includes(value));if(titleIndex>=0){rows=lines.slice(1).map(line=>{const values=parseLine(line);return {title:values[titleIndex],artist:artistIndex>=0?values[artistIndex]:''};});}}
  if(!rows.length)rows=lines.map(line=>{const parts=line.split(/\t|\s+[–—-]\s+/);return {title:parts[0],artist:parts.slice(1).join(' - ')};});
  return rows.filter(row=>row.title&& !/^(title|track name|song name)$/i.test(row.title)).slice(0,500).map((row,index)=>({videoId:`manual_${index+1}`,title:row.title,artist:row.artist||''}));
}
async function mapWithConcurrency(items,limit,worker){const results=new Array(items.length);let next=0,firstError=null;const run=async()=>{while(!firstError){const index=next++;if(index>=items.length)return;try{results[index]=await worker(items[index],index);}catch(error){firstError=firstError||error;return;}}};await Promise.all(Array.from({length:Math.min(limit,items.length)},run));if(firstError)throw firstError;return results;}

function sessionJobs(session) {
  const spotifyUserId = session?.accounts?.spotifyUserId || '';
  reattachMigrationJobs([...migrationJobs.values()], { sessionId: session.id, spotifyUserId });
  return [...migrationJobs.values()].filter((job) => migrationVisible(job, { sessionId: session.id, spotifyUserId }));
}
function findPlaylistJob(session, destination, source, playlistId) {
  return sessionJobs(session).find((job) => job.destination === destination && job.source === source && job.playlists?.some((playlist) => playlist.playlistId === playlistId)) || null;
}
function cloneTrack(track) {
  return {
    id: track.id || track.videoId,
    videoId: track.videoId || track.id,
    uri: track.uri || '',
    title: track.title || '',
    artist: track.artist || '',
    album: track.album || '',
    duration: track.duration || '',
    durationMs: track.durationMs || null,
    isrc: track.isrc || '',
    position: track.position,
    state: 'pending',
    match: null,
    candidates: [],
  };
}
function createMigrationJob({ session, destination, source, playlists, write, smartSync }) {
  const copies = playlists.map((playlist) => ({
    playlistId: playlist.playlistId,
    title: playlist.title || 'Music playlist',
    tracks: playlist.tracks.map(cloneTrack),
    writtenUris: [],
    spotifyPlaylistId: null,
    url: null,
  }));
  const flat = copies.flatMap((playlist) => playlist.tracks);
  const deduped = dedupeTracks(flat);
  const job = {
    id: newMigrationId(),
    sessionId: session.id,
    spotifyUserId: session.accounts?.spotifyUserId || null,
    status: 'running',
    pauseReason: null,
    pausedUntil: null,
    pausedUntilMs: null,
    callsUsedAtPause: null,
    destination,
    source,
    write: Boolean(write),
    smartSync: Boolean(smartSync),
    playlists: copies,
    uniqueTracks: deduped.uniqueCount,
    deduped: deduped.deduped,
    estimate: null,
    notice: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  migrationJobs.set(job.id, job);
  return job;
}
function seedJobFromCheckpoint(job, playlist, checkpoint) {
  if (!checkpoint?.tracks?.length) return;
  const byId = new Map(checkpoint.tracks.map((track) => [track.videoId || track.id, track]));
  playlist.tracks = playlist.tracks.map((track) => {
    const saved = byId.get(track.videoId || track.id);
    if (!saved) return track;
    return { ...track, ...saved, state: 'resolved' };
  });
  const byKey = new Map();
  for (const track of playlist.tracks) {
    if (track.state === 'resolved') byKey.set(trackIdentity(track).key, track);
  }
  playlist.tracks = playlist.tracks.map((track) => {
    if (track.state === 'resolved') return track;
    const saved = byKey.get(trackIdentity(track).key);
    if (!saved) return track;
    const results = saved.candidates?.length ? saved.candidates : saved.match ? [saved.match] : [];
    return decorateTrack(track, results, { fromCache: true, alreadyInTarget: saved.alreadyInTarget });
  });
}
async function estimateJob(session, job) {
  const clientId = spotifyClientKey(session);
  const seen = new Set();
  let searchCalls = 0;
  for (const playlist of job.playlists) {
    for (const track of playlist.tracks) {
      if (track.state === 'resolved') continue;
      const identity = trackIdentity(track);
      if (seen.has(identity.key)) continue;
      seen.add(identity.key);
      if (identity.uri) continue;
      const cached = await matchCache.getSpotify(identity, null, spotifyMarket(session));
      if (cached.hit) continue;
      searchCalls += 1;
    }
  }
  const matchedTracks = job.write ? job.playlists.reduce((sum, playlist) => sum + playlist.tracks.filter((track) => track.match).length, 0) : 0;
  const estimate = estimateMigrationCost({
    searchCalls,
    playlistCount: job.write ? job.playlists.length : 0,
    matchedTracks: job.write ? Math.max(matchedTracks, searchCalls) : 0,
  });
  const chunk = planBudgetChunk({ estimate, remaining: spotifyGate.remainingBudget(clientId) });
  job.estimate = { ...estimate, ...chunk };
  job.notice = chunk.message;
  return job.estimate;
}
function saveJobCheckpoint(session, job) {
  session.checkpoints ||= new Map();
  for (const playlist of job.playlists) {
    const key = `${job.destination}:${job.source}:${playlist.playlistId}`;
    if (job.status === 'completed') {
      session.checkpoints.delete(key);
      void supabase.deleteCheckpoint(key, session.id);
      continue;
    }
    const tracks = playlist.tracks.filter((track) => track.state === 'resolved');
    const payload = {
      checkpointKey: key,
      migrationId: job.id,
      title: playlist.title,
      destination: job.destination,
      source: job.source,
      playlistId: playlist.playlistId,
      tracks,
      matched: tracks.filter((track) => track.match).length,
      unmatched: tracks.filter((track) => !track.match).length,
      partial: true,
      totalSourceTracks: playlist.tracks.length,
      stoppedAtIndex: tracks.length,
      quotaExceeded: job.pauseReason === 'quota',
      pauseReason: job.pauseReason || null,
      pausedUntil: job.pausedUntil || null,
      retryAfter: job.pausedUntilMs ? Math.max(1, Math.ceil((job.pausedUntilMs - Date.now()) / 1000)) : null,
      warning: job.notice || null,
      estimate: job.estimate || null,
      resolved: tracks.length,
      pending: playlist.tracks.length - tracks.length,
      updatedAt: job.updatedAt || new Date().toISOString(),
    };
    session.checkpoints.set(key, payload);
    void supabase.saveCheckpoint(session.id, { ...payload, status: job.status, pausedUntilMs: job.pausedUntilMs || null });
  }
  scheduleJobFlush();
}
function matchResponseFromJob(job, playlist) {
  const done = job.status === 'completed';
  const tracks = done ? playlist.tracks : playlist.tracks.filter((track) => track.state === 'resolved');
  return {
    migrationId: job.id,
    title: playlist.title,
    destination: job.destination,
    source: job.source,
    tracks,
    matched: tracks.filter((track) => track.match).length,
    unmatched: tracks.filter((track) => track.state === 'resolved' && !track.match).length,
    partial: !done,
    totalSourceTracks: playlist.tracks.length,
    stoppedAtIndex: tracks.length,
    quotaExceeded: job.pauseReason === 'quota',
    pauseReason: job.pauseReason || null,
    pausedUntil: job.pausedUntil || null,
    retryAfter: job.pausedUntilMs ? Math.max(1, Math.ceil((job.pausedUntilMs - Date.now()) / 1000)) : null,
    warning: done ? null : job.notice || null,
    notice: job.notice || '',
    resolved: playlist.tracks.filter((track) => track.state === 'resolved').length,
    pending: playlist.tracks.filter((track) => track.state !== 'resolved').length,
    estimate: job.estimate || null,
    status: job.status,
  };
}
async function writeJobPlaylist(session, { name, uris, playlistId }) {
  let id = playlistId;
  let url = null;
  if (!id) {
    const created = await spotifyApi(session, '/me/playlists', {
      method: 'POST',
      priority: 'high',
      body: JSON.stringify({ name, description: 'Transferred with migrate. Track matches were reviewed in migrate.', public: false }),
    });
    if (!created.id) throw new Error('Spotify did not return the new playlist ID.');
    id = created.id;
    url = created.external_urls?.spotify || null;
  }
  for (let i = 0; i < uris.length; i += 100) {
    const batch = uris.slice(i, i + 100);
    await spotifyApi(session, `/playlists/${encodeURIComponent(id)}/items`, {
      method: 'POST',
      priority: 'high',
      body: JSON.stringify({ uris: batch }),
    });
  }
  session.spotifyPlaylistsCache = null;
  return { id, url, addedCount: uris.length };
}
function scheduleJobResume(job) {
  const existing = jobTimers.get(job.id);
  if (existing) clearTimeout(existing);
  if (job.status !== 'paused' || !job.pausedUntilMs || job.pausedUntilMs <= Date.now()) {
    jobTimers.delete(job.id);
    return;
  }
  const delay = Math.min(job.pausedUntilMs - Date.now(), 2147483647);
  const timer = setTimeout(() => { void kickJob(job.id); }, delay);
  if (timer.unref) timer.unref();
  jobTimers.set(job.id, timer);
}
async function runSpotifyJob(session, job) {
  if (job.lock) return job;
  job.lock = true;
  if (session.accounts?.spotifyUserId) job.spotifyUserId = session.accounts.spotifyUserId;
  const clientId = spotifyClientKey(session);
  const resolver = catalogResolverFor(session);
  try {
    if (job.smartSync && job.destination === 'spotify' && session.tokens?.spotify) {
      for (const playlist of job.playlists) {
        const index = await buildExistingSpotifyTargetIndex(session, playlist.title);
        if (!index) continue;
        playlist.spotifyPlaylistId = playlist.spotifyPlaylistId || index.playlistId;
        playlist.tracks = playlist.tracks.map((track) => {
          if (track.state === 'resolved') return track;
          const hit = index.findMatch(track);
          return hit ? decorateTrack(track, [hit], { alreadyInTarget: true, fromCache: true }) : track;
        });
      }
    }
    await estimateJob(session, job);
    await runMigration(job, {
      plan: (track) => resolver.plan(track),
      search: (track) => resolver.resolve(track),
      remainingBudget: () => spotifyGate.remainingBudget(clientId),
      callsUsed: () => spotifyGate.snapshot(clientId).callsUsed,
      budgetResetsAt: () => {
        const snap = spotifyGate.snapshot(clientId);
        return (snap.budgetWindowStartedAt || Date.now()) + spotifyGate.budgetWindowMs;
      },
      quotaPause: () => spotifyGate.quotaPause(clientId),
      writePlaylist: (payload) => writeJobPlaylist(session, payload),
      onUpdate: async () => saveJobCheckpoint(session, job),
    });
    if (job.pauseReason === 'budget') {
      const pause = spotifyGate.quotaPause(clientId);
      if (pause) {
        job.pauseReason = 'quota';
        job.pausedUntilMs = pause.pausedUntilMs;
        job.pausedUntil = new Date(pause.pausedUntilMs).toISOString();
        job.notice = buildNotice(job);
      }
      job.callsUsedAtPause = spotifyGate.snapshot(clientId).callsUsed;
    }
  } catch (error) {
    if (error.status === 401 || error.code === 'AUTH_REQUIRED') {
      job.status = 'paused';
      job.pauseReason = 'spotify_signed_out';
      job.notice = buildNotice(job);
    } else {
      throw error;
    }
  } finally {
    job.lock = false;
    saveJobCheckpoint(session, job);
    scheduleJobResume(job);
  }
  return job;
}
async function kickJob(id) {
  const job = migrationJobs.get(id);
  if (!job || job.status === 'completed' || job.lock) return;
  if (job.pausedUntilMs && job.pausedUntilMs > Date.now()) {
    scheduleJobResume(job);
    return;
  }
  const session = sessions.get(job.sessionId);
  const clientId = session ? spotifyClientKey(session) : '__default__';
  if (job.pauseReason === 'budget') {
    const used = spotifyGate.snapshot(clientId).callsUsed;
    const pausedAt = job.callsUsedAtPause ?? used;
    if (used >= pausedAt && used > 0) return;
  }
  if (!session?.tokens?.spotify) {
    job.status = 'paused';
    job.pauseReason = 'spotify_signed_out';
    job.notice = buildNotice(job);
    scheduleJobFlush();
    return;
  }
  try {
    await runSpotifyJob(session, job);
  } catch (error) {
    console.error(error);
  }
}
function kickSessionJobs(session) {
  for (const job of sessionJobs(session)) {
    if (job.status === 'completed') continue;
    void kickJob(job.id);
  }
}

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,BASE);const session=getSession(req,res);
  try {
    if(url.pathname==='/health')return send(res,200,{ok:true});
    if(url.pathname==='/api/status'&&req.method==='GET'){
      const spClientId=getSpotifyClientId(session);
      const quota=spotifyGate.getPublicStatus(spotifyClientKey(session));
      const mine=sessionJobs(session);
      return send(res,200,{youtube:Boolean(session.tokens.google),youtubeRefreshReady:Boolean(session.tokens.google?.refreshToken),spotify:Boolean(session.tokens.spotify),spotifyRefreshReady:Boolean(session.tokens.spotify?.refreshToken),spotifyConfigured:Boolean(spClientId),spotifyCustomClientId:Boolean(session.spotifyClientId),spotifyClientIdHint:maskClientId(spClientId),spotifyQuotaRetryAfter:quota.retryAfterSeconds,spotifyQuota:quota,spotifyCachedTracks:persistentSpotifyCache.size,migrations:{active:mine.filter((job)=>job.status==='running').length,paused:mine.filter((job)=>job.status==='paused').length},database:supabase.getStatus(),apple:Boolean(session.tokens.apple?.userToken),appleConfigured:appleConfigured(),qqConfigured:qqConfigured(),accounts:{youtube:session.accounts?.youtube||null,spotify:session.accounts?.spotify||null,apple:session.accounts?.apple||null}});
    }
    if(url.pathname==='/api/spotify/client-id'&&req.method==='POST'){
      const input=await bodyJson(req);const nextId=String(input.clientId||'').trim();
      if(nextId&&!/^[A-Za-z0-9]{16,64}$/.test(nextId))return send(res,400,{error:'Enter a valid Spotify Client ID (16–64 alphanumeric characters), or leave blank to use the server default.'});
      const prevId=getSpotifyClientId(session);session.spotifyClientId=nextId||null;const activeId=getSpotifyClientId(session);
      if(activeId!==prevId){delete session.tokens.spotify;delete session.oauth.spotify;session.spotifyPlaylistsCache=null;if(session.accounts){delete session.accounts.spotify;delete session.accounts.spotifyUserId;}}
      const quota=spotifyGate.getPublicStatus(activeId||'__default__');
      return send(res,200,{ok:true,spotifyConfigured:Boolean(activeId),spotifyCustomClientId:Boolean(session.spotifyClientId),spotifyClientIdHint:maskClientId(activeId),spotifyQuotaRetryAfter:quota.retryAfterSeconds,spotifyQuota:quota,disconnected:activeId!==prevId});
    }
    if(url.pathname==='/api/ai/status'&&req.method==='GET')return send(res,200,getAIStatus());
    if(url.pathname==='/api/apple/developer-token'&&req.method==='GET')return send(res,200,{developerToken:appleDeveloperToken(),storefront:appleConfig().storefront});
    if(url.pathname==='/auth/apple/connect'&&req.method==='POST'){
      requireProvider('apple');const input=await bodyJson(req);if(typeof input.musicUserToken!=='string'||input.musicUserToken.length<20||input.musicUserToken.length>10000)return send(res,400,{error:'Apple Music did not return a valid user token.'});session.tokens.apple={userToken:input.musicUserToken};try{const storefront=await appleApi(session,'/v1/me/storefront',{},true);session.accounts={...session.accounts,apple:'Connected Apple Music account',appleStorefront:storefront.data?.[0]?.id||appleConfig().storefront};}catch(error){delete session.tokens.apple;throw error;}return send(res,200,{ok:true,account:session.accounts.apple,storefront:session.accounts.appleStorefront});
    }
    if(url.pathname==='/auth/spotify/start'){
      requireProvider('spotify',session);const clientId=getSpotifyClientId(session);const state=random(24),verifier=random(48);session.oauth.spotify={state,verifier,clientId};const challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
      const auth=new URL('https://accounts.spotify.com/authorize');Object.entries({client_id:clientId,response_type:'code',redirect_uri:safeRedirect(process.env.SPOTIFY_REDIRECT_URI,`${BASE}/auth/spotify/callback`),scope:'playlist-read-private playlist-read-collaborative playlist-modify-private',state,code_challenge_method:'S256',code_challenge:challenge}).forEach(([k,v])=>auth.searchParams.set(k,v));return redirect(res,auth.toString());
    }
    if(url.pathname==='/auth/google/start'){
      requireProvider('google');const state=random(24);session.oauth.google={state};const auth=new URL('https://accounts.google.com/o/oauth2/v2/auth');Object.entries({client_id:process.env.GOOGLE_CLIENT_ID,response_type:'code',redirect_uri:safeRedirect(process.env.GOOGLE_REDIRECT_URI,`${BASE}/auth/google/callback`),scope:'https://www.googleapis.com/auth/youtube.readonly',access_type:'offline',include_granted_scopes:'true',prompt:'consent',state}).forEach(([k,v])=>auth.searchParams.set(k,v));return redirect(res,auth.toString());
    }
    if(url.pathname.startsWith('/auth/')&&url.pathname.endsWith('/callback')){
      const provider=url.pathname.includes('spotify')?'spotify':'google';const pending=session.oauth[provider];if(!pending||url.searchParams.get('state')!==pending.state)return send(res,400,{error:'OAuth state did not match. Start sign-in again.'});if(url.searchParams.has('error'))return redirect(res,`/?auth=${provider}-cancelled`);
      const redirectUri=safeRedirect(process.env[provider==='spotify'?'SPOTIFY_REDIRECT_URI':'GOOGLE_REDIRECT_URI'],`${BASE}/auth/${provider}/callback`);const params={grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:redirectUri};let authHeader;
      const spClient=provider==='spotify'?(pending.clientId||getSpotifyClientId(session)):null;
      if(provider==='spotify'){params.client_id=spClient;params.code_verifier=pending.verifier;}else{params.client_id=process.env.GOOGLE_CLIENT_ID;params.client_secret=process.env.GOOGLE_CLIENT_SECRET;}
      const token=await jsonFetch(provider==='spotify'?'https://accounts.spotify.com/api/token':'https://oauth2.googleapis.com/token',{method:'POST',spotifyClientId:spClient,headers:{'Content-Type':'application/x-www-form-urlencoded',...(authHeader?{Authorization:authHeader}:{})},body:new URLSearchParams(params)});
      session.tokens[provider==='spotify'?'spotify':'google']={accessToken:token.access_token,refreshToken:token.refresh_token||session.tokens[provider==='spotify'?'spotify':'google']?.refreshToken,expiresAt:Date.now()+token.expires_in*1000};session.oauth[provider]=null;
      if(provider==='spotify'){let spName='Connected Spotify account',spId=null,spMarket='';try{const me=await spotifyApi(session,'/me');spName=me.display_name||spName;spId=me.id||null;spMarket=optionalMarket(me.country);}catch{}session.accounts={...session.accounts,spotify:spName,spotifyUserId:spId};if(spMarket)session.accounts.spotifyMarket=spMarket;kickSessionJobs(session);}else{const me=await googleApi(session,'channels',{part:'snippet',mine:true});session.accounts={...session.accounts,youtube:me.items?.[0]?.snippet?.title||'Connected YouTube channel'};}
      return redirect(res,`/?connected=${provider}`);
    }
    if(url.pathname==='/auth/logout'&&req.method==='POST'){
      const input=await bodyJson(req);const key=input.provider==='youtube'?'google':input.provider==='apple'?'apple':'spotify';delete session.tokens[key];if(input.provider==='spotify')session.spotifyPlaylistsCache=null;if(session.accounts){delete session.accounts[input.provider];if(input.provider==='apple')delete session.accounts.appleStorefront;if(input.provider==='spotify')delete session.accounts.spotifyUserId;}return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/youtube/playlists'&&req.method==='GET'){
      const out=[];let pageToken;do{const data=await googleApi(session,'playlists',{part:'snippet,contentDetails,status',mine:true,maxResults:50,pageToken});out.push(...(data.items||[]).map(p=>({id:p.id,title:p.snippet?.title||'Untitled playlist',description:p.snippet?.description||'',count:p.contentDetails?.itemCount||0,privacy:p.status?.privacyStatus||'private',image:p.snippet?.thumbnails?.medium?.url||p.snippet?.thumbnails?.default?.url||''})));pageToken=data.nextPageToken;}while(pageToken&&out.length<1000);return send(res,200,{playlists:out});
    }
    if(url.pathname==='/api/spotify/playlists'&&req.method==='GET'){
      const out=await listSpotifyPlaylists(session,{forceRefresh:true});return send(res,200,{playlists:out});
    }
    if(url.pathname==='/api/import/files'&&req.method==='POST'){
      const input=await bodyJson(req,8*1024*1024);const files=Array.isArray(input.files)?input.files:[];if(!files.length)return send(res,400,{error:'Select one or more CSV, JSON, or text playlist files.'});const parsed=parseImportedFiles(files);if(!parsed.length)return send(res,400,{error:'No readable track rows were found in those files.'});const saved=parsed.map(pl=>saveImportedPlaylist(session,'file',pl.title,pl.tracks));return send(res,200,{playlists:saved});
    }
    if(url.pathname==='/api/source/export'&&req.method==='POST'){
      const input=await bodyJson(req);const sourceProvider=['spotify','qq','netease','file'].includes(input.source)?input.source:'youtube';if(typeof input.playlistId!=='string'||!input.playlistId)return send(res,400,{error:'Choose a valid playlist to export.'});const tracks=await getSourcePlaylist(session,sourceProvider,input.playlistId);const title=String(input.title||'playlist').trim();return send(res,200,{title,count:tracks.length,csv:tracksToCsv(title,tracks)});
    }
    if(url.pathname==='/api/source/enrich'&&req.method==='POST'){
      const input=await bodyJson(req);const sourceProvider=['spotify','qq','netease','file'].includes(input.source)?input.source:'youtube';if(typeof input.playlistId!=='string'||!input.playlistId)return send(res,400,{error:'Choose a valid playlist to enrich.'});const source=await getSourcePlaylist(session,sourceProvider,input.playlistId);const title=String(input.title||'playlist').trim();let enrichedCount=0;const out=[];
      for(const track of source){const dz=track.isrc?null:await deezerEnrichTrack(track);const merged={...track,isrc:track.isrc||dz?.isrc||'',durationMs:track.durationMs||dz?.durationMs||null,duration:track.duration||formatDuration(dz?.durationMs)||''};if(dz?.isrc)enrichedCount++;out.push(merged);}
      if(session.importedPlaylists?.has(input.playlistId))session.importedPlaylists.get(input.playlistId).tracks=out;
      return send(res,200,{title,count:out.length,enrichedCount,tracks:out,csv:tracksToCsv(title,out)});
    }
    if(url.pathname==='/api/qq/playlist'&&req.method==='POST'){
      const input=await bodyJson(req);const dissId=parseQqPlaylistId(input.url);if(!dissId)return send(res,400,{error:'Paste a QQ Music playlist link or its numeric playlist ID.'});const result=await fetchQqPlaylist(dissId);if(!result.tracks.length)return send(res,404,{error:'QQ Music returned no readable tracks for this playlist.'});const playlist=saveImportedPlaylist(session,'qq',result.title,result.tracks);return send(res,200,{playlist});
    }
    if(url.pathname==='/api/import/netease'&&req.method==='POST'){
      const input=await bodyJson(req);const tracks=parseManualTrackList(input.tracks);if(!tracks.length)return send(res,400,{error:'Paste at least one track. Use one “Title - Artist” row or tab-separated Title and Artist columns per line.'});const title=String(input.title||'NetEase Cloud Music playlist').trim().slice(0,120)||'Imported playlist';const playlist=saveImportedPlaylist(session,'netease',title,tracks);return send(res,200,{playlist});
    }
    if(url.pathname==='/api/migrations'&&req.method==='GET'){
      return send(res,200,{migrations:sessionJobs(session).map((job)=>publicMigrationView(job))});
    }
    const migrationDetail=url.pathname.match(/^\/api\/migrations\/([A-Za-z0-9_-]{8,80})$/);
    if(migrationDetail&&req.method==='GET'){
      const job=migrationJobs.get(migrationDetail[1]);
      if(!migrationVisible(job,{sessionId:session.id,spotifyUserId:session.accounts?.spotifyUserId||''}))return send(res,404,{error:'Migration not found.'});
      if(job.sessionId!==session.id&&session.accounts?.spotifyUserId)job.sessionId=session.id;
      return send(res,200,publicMigrationView(job,{includeTracks:true}));
    }
    if(url.pathname==='/api/migrations'&&req.method==='POST'){
      const input=await bodyJson(req);
      const destination=input.destination==='apple'?'apple':'spotify';
      const sourceProvider=['spotify','file','qq','netease'].includes(input.source)?input.source:'youtube';
      const requested=Array.isArray(input.playlists)?input.playlists:[];
      if(!requested.length||requested.length>100)return send(res,400,{error:'Include between 1 and 100 playlists.'});
      if(destination!=='spotify')return send(res,400,{error:'Migrations currently build Spotify playlists.'});
      const playlists=[];
      for(const item of requested){
        if(!item||typeof item.playlistId!=='string'||item.playlistId.length>200)return send(res,400,{error:'Choose a valid playlist.'});
        const tracks=await getSourcePlaylist(session,sourceProvider,item.playlistId);
        playlists.push({playlistId:item.playlistId,title:String(item.title||'Music playlist').slice(0,120),tracks});
      }
      const total=playlists.reduce((sum,playlist)=>sum+playlist.tracks.length,0);
      if(total>10000)return send(res,400,{error:'This migration is larger than 10,000 tracks.'});
      const job=createMigrationJob({session,destination,source:sourceProvider,playlists,write:input.write!==false,smartSync:Boolean(input.smartSync)});
      await estimateJob(session,job);
      void runSpotifyJob(session,job).catch((error)=>console.error(error));
      return send(res,202,publicMigrationView(job,{includeTracks:true}));
    }
    if(url.pathname==='/api/match'&&req.method==='POST'){
      const input=await bodyJson(req);const destination=input.destination==='apple'?'apple':'spotify';const sourceProvider=['spotify','file','qq','netease'].includes(input.source)?input.source:'youtube';const smartSync=Boolean(input.smartSync);if(typeof input.playlistId!=='string'||input.playlistId.length>200)return send(res,400,{error:'Choose a valid playlist.'});if(destination==='apple'&&!session.tokens.apple?.userToken)return send(res,401,{error:'Connect Apple Music before searching its catalog.'});let source=await getSourcePlaylist(session,sourceProvider,input.playlistId);if(Array.isArray(input.trackIds)){const requested=[...new Set(input.trackIds.filter(id=>typeof id==='string'))];const available=new Set(source.map(track=>track.videoId));if(!requested.length||requested.some(id=>!available.has(id)))return send(res,400,{error:'One or more selected tracks are no longer in this playlist.'});const selected=new Set(requested);source=source.filter(track=>selected.has(track.videoId));}if(!source.length)return send(res,200,{title:input.title||'Playlist',destination,source:sourceProvider,tracks:[],matched:0,unmatched:0,partial:false,totalSourceTracks:0,resolved:0,pending:0});
      if(destination==='apple'){
        const tracks=[];
        for(const track of source){
          const candidates=await appleSearch(session,track);
          const ranked=candidates.map(candidate=>({...candidate,...scoreCandidate(track,candidate)})).sort((a,b)=>b.score-a.score);
          const best=ranked[0];
          tracks.push({...track,alreadyInTarget:false,match:best&&best.score>=82?best:null,candidates:ranked,state:'resolved'});
        }
        return send(res,200,{title:input.title||'Music playlist',destination,source:sourceProvider,tracks,matched:tracks.filter(t=>t.match).length,unmatched:tracks.filter(t=>!t.match).length,partial:false,totalSourceTracks:source.length,resolved:tracks.length,pending:0,status:'completed'});
      }
      let job=findPlaylistJob(session,destination,sourceProvider,input.playlistId);
      if(!job||job.status==='completed'){
        job=createMigrationJob({session,destination,source:sourceProvider,playlists:[{playlistId:input.playlistId,title:input.title||'Music playlist',tracks:source}],write:false,smartSync});
        const remote=await supabase.listCheckpoints(session.id);
        const saved=(session.checkpoints&&session.checkpoints.get(`${destination}:${sourceProvider}:${input.playlistId}`))||(Array.isArray(remote)?remote.find((item)=>item.playlistId===input.playlistId&&item.destination===destination):null);
        seedJobFromCheckpoint(job,job.playlists[0],saved);
      }
      await runSpotifyJob(session,job);
      return send(res,200,matchResponseFromJob(job,job.playlists[0]));
    }
    if(url.pathname==='/api/checkpoints'&&req.method==='GET'){
      const remote=await supabase.listCheckpoints(session.id);
      const merged=new Map((Array.isArray(remote)?remote:[]).map(c=>[c.checkpointKey,c]));
      for(const [k,v]of session.checkpoints||[])if(!merged.has(k))merged.set(k,v);
      return send(res,200,{checkpoints:[...merged.values()]});
    }
    if(url.pathname==='/api/checkpoints/delete'&&req.method==='POST'){
      const input=await bodyJson(req);const key=String(input.checkpointKey||'').trim();if(!key)return send(res,400,{error:'checkpointKey is required.'});
      session.checkpoints?.delete(key);
      await supabase.deleteCheckpoint(key,session.id);
      return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/sort/audit'&&req.method==='POST'){
      const input=await bodyJson(req);
      const sourceProvider=['spotify','file','qq','netease'].includes(input.source)?input.source:'youtube';
      if(typeof input.playlistId!=='string'||input.playlistId.length>200)return send(res,400,{error:'Choose a valid playlist.'});
      const source=await getSourcePlaylist(session,sourceProvider,input.playlistId);
      if(!source.length)return send(res,400,{error:'This playlist has no available tracks to audit.'});
      const title=String(input.title||'Music playlist').slice(0,120);
      const audit=auditPlaylist(source,title);
      return send(res,200,{...audit,sourceTracks:source,source:sourceProvider,sourcePlaylist:title});
    }
    if(url.pathname==='/api/sort/apply'&&req.method==='POST'){
      const input=await bodyJson(req);
      const sourceProvider=['spotify','file','qq','netease'].includes(input.source)?input.source:'youtube';
      if(typeof input.playlistId!=='string'||input.playlistId.length>200)return send(res,400,{error:'Choose a valid source playlist.'});
      const source=await getSourcePlaylist(session,sourceProvider,input.playlistId);
      const byId=new Map(source.map(track=>[track.videoId,track]));
      const groups=Array.isArray(input.playlists)?input.playlists:[];
      if(!groups.length)return send(res,400,{error:'Include at least one clean playlist group to save.'});
      if(sourceProvider==='file'&&input.replaceSource!==false)session.importedPlaylists?.delete(input.playlistId);
      const created=[];
      for(const group of groups.slice(0,24)){
        const name=String(group?.name||'').trim().slice(0,100);
        const rawIds=Array.isArray(group?.trackIds)?group.trackIds:[];
        const tracks=rawIds.map(id=>{const src=byId.get(id);if(!src)return null;const meta=classifyTrack(src);return {...src,genre:meta.genre,emotion:meta.emotion,language:meta.language,country:meta.country};}).filter(Boolean);
        if(!name||!tracks.length)continue;
        created.push(saveImportedPlaylist(session,'file',name,tracks));
      }
      if(!created.length)return send(res,400,{error:'No matching tracks were found for those playlists.'});
      const allWorkspace=[...(session.importedPlaylists?.entries()||[])].filter(([,pl])=>pl.source==='file').map(([id,pl])=>({id,title:pl.title,count:pl.tracks.length,privacy:'Local file',source:'file'}));
      return send(res,200,{ok:true,created,playlists:allWorkspace});
    }
    if(url.pathname==='/api/ai/suggest'&&req.method==='POST'){
      const input=await bodyJson(req);const sourceProvider=['spotify','file','qq','netease'].includes(input.source)?input.source:'youtube';if(typeof input.playlistId!=='string'||input.playlistId.length>200)return send(res,400,{error:'Choose a valid playlist.'});if(typeof input.request==='string'&&input.request.length>1000)return send(res,400,{error:'Keep the playlist request under 1,000 characters.'});const source=await getSourcePlaylist(session,sourceProvider,input.playlistId);if(!source.length)return send(res,400,{error:'This playlist has no available tracks to analyze.'});const title=String(input.title||'Music playlist').slice(0,120);const mode=['smart','ai','auto'].includes(input.mode)?input.mode:'auto';const plan=await buildPlaylistPlan(source,String(input.request||'').trim(),title,{mode});const ai=getAIStatus();const isBuiltIn=plan.engine==='built-in-rules';return send(res,200,{...plan,sourceTracks:source,source:sourceProvider,provider:isBuiltIn?'Built-in Smart Engine':ai.provider,model:isBuiltIn?'taxonomy-v1':ai.model,sourcePlaylist:title});
    }
    if(url.pathname==='/api/history'&&req.method==='GET'){
      const remote=await supabase.listTransfers(session.id);
      if(Array.isArray(remote)){
        const merged=new Map(remote.map(item=>[item.txId,item]));
        for(const localTx of session.transferHistory||[])if(!merged.has(localTx.txId))merged.set(localTx.txId,localTx);
        return send(res,200,{history:[...merged.values()]});
      }
      return send(res,200,{history:session.transferHistory||[]});
    }
    if(url.pathname==='/api/transfer/rollback'&&req.method==='POST'){
      const input=await bodyJson(req);let tx=(session.transferHistory||[]).find(item=>item.txId===input.txId);if(!tx)tx=await supabase.findTransfer(input.txId,session.id);if(!tx)return send(res,404,{error:'Transfer transaction not found in current session.'});if(tx.rolledBack)return send(res,400,{error:'This transfer was already rolled back.'});if(tx.destination!=='spotify')return send(res,400,{error:'Rollback is supported only for Spotify destination playlists.'});
      if(tx.action==='created'){
        await spotifyApi(session,`/playlists/${encodeURIComponent(tx.playlistId)}/followers`,{method:'DELETE'});
      }else if(tx.addedUris?.length){
        for(let i=0;i<tx.addedUris.length;i+=100){
          const batch=tx.addedUris.slice(i,i+100);
          await spotifyApi(session,`/playlists/${encodeURIComponent(tx.playlistId)}/items`,{method:'DELETE',body:JSON.stringify({items:batch.map(uri=>({uri}))})});
        }
      }
      tx.rolledBack=true;session.spotifyPlaylistsCache=null;void supabase.markRolledBack(tx.txId,session.id);return send(res,200,{ok:true,tx});
    }
    if(url.pathname==='/api/transfer'&&req.method==='POST'){
      const input=await bodyJson(req);const destination=input.destination==='apple'?'apple':'spotify';const name=String(input.name||'').trim().slice(0,100);const smartSync=Boolean(input.smartSync);const existingId=typeof input.existingPlaylistId==='string'&&/^[A-Za-z0-9-]+$/.test(input.existingPlaylistId)?input.existingPlaylistId:null;const validUri=destination==='apple'?/^apple:song:[A-Za-z0-9.-]+$/:/^spotify:track:[A-Za-z0-9]+$/;const uris=(Array.isArray(input.uris)?input.uris:[]).filter(uri=>typeof uri==='string'&&validUri.test(uri));if(!name&&!existingId)return send(res,400,{error:'Playlist name is required.'});if(!uris.length)return send(res,400,{error:'Select at least one matched song.'});
      if(destination==='spotify'){
        let playlistId=existingId,playlistName=name,playlistUrl=null,action=existingId?'updated':'created',urisToAdd=uris,skippedExisting=0;
        if(!playlistId&&smartSync&&name){
          const owned=await listSpotifyPlaylists(session);
          const myId=session.accounts?.spotifyUserId;
          const match=owned.find(p=>p.title.trim().toLowerCase()===name.toLowerCase()&&(!myId||!p.ownerId||p.ownerId===myId));
          if(match){playlistId=match.id;playlistName=match.title;playlistUrl=match.url;action='updated';}
        }
        if(playlistId){
          if(existingId&&!playlistUrl){
            const existing=await spotifyApi(session,`/playlists/${encodeURIComponent(existingId)}?fields=id,name,external_urls.spotify`);
            playlistId=existing.id||existingId;playlistName=existing.name||name;playlistUrl=existing.external_urls?.spotify||null;
          }
          if(smartSync){
            const currentItems=await spotifyPlaylistItems(session,playlistId);
            const existingSet=new Set(currentItems.map(item=>item.uri).filter(Boolean));
            const seenBatch=new Set();
            urisToAdd=[];
            for(const u of uris){
              if(existingSet.has(u)||seenBatch.has(u)){skippedExisting+=1;continue;}
              seenBatch.add(u);urisToAdd.push(u);
            }
          }
        }else{
          const created=await spotifyApi(session,'/me/playlists',{method:'POST',body:JSON.stringify({name,description:'Transferred with migrate. Track matches were reviewed in migrate.',public:false})});
          if(!created.id)throw new Error('Spotify did not return the new playlist ID.');
          playlistId=created.id;playlistName=created.name||name;playlistUrl=created.external_urls?.spotify||null;
        }
        let addedCount=0;
        if(urisToAdd.length){
          try{
            for(let i=0;i<urisToAdd.length;i+=100){
              const batch=urisToAdd.slice(i,i+100);
              await spotifyApi(session,`/playlists/${encodeURIComponent(playlistId)}/items`,{method:'POST',body:JSON.stringify({uris:batch})});
              addedCount+=batch.length;
            }
          }catch(err){
            err.partialTransfer={playlistId,playlistName,playlistUrl,addedCount,remainingUris:urisToAdd.slice(addedCount)};
            throw err;
          }
        }else if(action==='updated'){
          action='skipped_existing';
        }
        session.spotifyPlaylistsCache=null;
        const tx=action!=='skipped_existing'?recordTransferTx(session,{destination:'spotify',action,playlistId,playlistName,url:playlistUrl,addedUris:urisToAdd,addedCount,skippedExisting}):null;
        return send(res,200,{ok:true,id:playlistId,name:playlistName,action,count:addedCount,skippedExisting,privacy:'private',url:playlistUrl,txId:tx?.txId||null});
      }
      if(!session.tokens.apple?.userToken)return send(res,401,{error:'Connect Apple Music before creating a playlist.'});
      const appleIds=uris.map(uri=>uri.slice('apple:song:'.length));
      let targetAppleId=existingId,appleName=name,appleAction=existingId?'updated':'created',idsToAdd=appleIds,skippedApple=0;
      if(!targetAppleId&&smartSync&&name){
        try{
          const lib=await appleApi(session,'/v1/me/library/playlists?limit=100',{},true);
          const match=(lib.data||[]).find(p=>String(p.attributes?.name||'').trim().toLowerCase()===name.toLowerCase());
          if(match){targetAppleId=match.id;appleName=match.attributes?.name||name;appleAction='updated';}
        }catch{}
      }
      if(targetAppleId){
        if(smartSync){
          try{
            const cur=await appleApi(session,`/v1/me/library/playlists/${encodeURIComponent(targetAppleId)}/tracks?limit=100`,{},true);
            const curSet=new Set((cur.data||[]).map(t=>t.attributes?.playParams?.catalogId||t.id).filter(Boolean));
            const seen=new Set();
            idsToAdd=[];
            for(const id of appleIds){if(curSet.has(id)||seen.has(id)){skippedApple+=1;continue;}seen.add(id);idsToAdd.push(id);}
          }catch{}
        }
        if(idsToAdd.length){
          await appleApi(session,`/v1/me/library/playlists/${encodeURIComponent(targetAppleId)}/tracks`,{method:'POST',body:JSON.stringify({data:idsToAdd.map(id=>({id,type:'songs'}))})},true);
        }else{appleAction='skipped_existing';}
        const tx=appleAction!=='skipped_existing'?recordTransferTx(session,{destination:'apple',action:'updated',playlistId:targetAppleId,playlistName:appleName,url:null,addedUris:idsToAdd.map(id=>`apple:song:${id}`),addedCount:idsToAdd.length,skippedExisting:skippedApple}):null;
        return send(res,200,{ok:true,id:targetAppleId,name:appleName,action:appleAction,count:idsToAdd.length,skippedExisting:skippedApple,url:null,txId:tx?.txId||null});
      }
      const created=await appleApi(session,'/v1/me/library/playlists',{method:'POST',body:JSON.stringify({attributes:{name,description:'Transferred with migrate. Track matches were reviewed in migrate.',isPublic:false},relationships:{tracks:{data:appleIds.map(id=>({id,type:'songs'}))}}})},true);
      const playlist=created.data?.[0];
      const tx=recordTransferTx(session,{destination:'apple',action:'created',playlistId:playlist?.id||null,playlistName:playlist?.attributes?.name||name,url:playlist?.attributes?.url||null,addedUris:uris,addedCount:appleIds.length,skippedExisting:0});
      return send(res,200,{ok:true,id:playlist?.id||null,name:playlist?.attributes?.name||name,action:'created',count:appleIds.length,skippedExisting:0,url:playlist?.attributes?.url||null,txId:tx.txId});
    }
    if(url.pathname==='/favicon.ico'&&req.method==='GET'){res.writeHead(204);return res.end();}
    if(req.method==='GET'){
      const file=url.pathname==='/'?'/index.html':url.pathname;const allowed=new Set(['/index.html','/styles.css','/app.js','/privacy.html','/terms.html']);if(!allowed.has(file))return send(res,404,{error:'Not found'});let body;try{body=fs.readFileSync(path.join(PUBLIC,file.slice(1)));}catch{return send(res,404,{error:'Not found'});}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});return res.end(body);
    }
    return send(res,404,{error:'Not found'});
  } catch(error) {console.error(error);const status=error.status||500;return send(res,status,{error:error.message||'Unexpected server error',reason:error.reason||null,retryAfter:error.retryAfter||null,partialTransfer:error.partialTransfer||null});}
});
setInterval(()=>{const cutoff=Date.now()-12*60*60*1000;for(const[id,s]of sessions)if(s.lastSeen<cutoff)sessions.delete(id);},60*60*1000).unref();
setInterval(()=>{for(const job of migrationJobs.values())void kickJob(job.id);},60*1000).unref();
if(require.main===module){
  loadMigrationJobs();
  for(const job of migrationJobs.values())scheduleJobResume(job);
  if(supabase.getStatus().configured){
    void supabase.warmCache(persistentSpotifyCache,800);
    void (async()=>{
      const bucket=new Map();
      await supabase.loadQuotaStates(bucket);
      for(const [clientId,row] of bucket)spotifyGate.hydrate(clientId,row);
    })();
  }
  server.listen(PORT,HOST,()=>console.log(`migrate running at http://${HOST==='0.0.0.0'?'127.0.0.1':HOST}:${PORT}${supabase.getStatus().configured?` (Supabase: ${supabase.getStatus().host})`:''}`));
}
module.exports={server,cleanSearchInputs,extractSpotifyUri,normalize,textSimilarity,score,scoreCandidate,parseImportedFiles,tracksToCsv,createSupabaseStore};
