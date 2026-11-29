const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getAIStatus, buildPlaylistPlan } = require('./ai-provider');

loadEnv();
const PORT = Number(process.env.PORT || 8787);
const BASE = process.env.APP_BASE_URL || `http://127.0.0.1:${PORT}`;
const PUBLIC = __dirname;
const sessions = new Map();
let appleDeveloperTokenCache = null;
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
  if(!id || !sessions.has(id)) { id=random(24); sessions.set(id,{oauth:{},tokens:{}}); res.setHeader('Set-Cookie',`migrate_sid=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`); }
  const session=sessions.get(id); session.lastSeen=Date.now(); return session;
}
function send(res,status,data,headers={}) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data)); }
function redirect(res,url) { res.writeHead(302,{Location:url,'Cache-Control':'no-store'});res.end(); }
async function bodyJson(req) { let raw='';for await(const chunk of req) {raw+=chunk;if(raw.length>1e6)throw new Error('Request too large');}return raw?JSON.parse(raw):{}; }
async function jsonFetch(url,options={}) { const response=await fetch(url,options);const text=await response.text();let data;try{data=text?JSON.parse(text):{};}catch{data={message:text};}if(!response.ok){const err=new Error(data.error?.message||data.errors?.[0]?.detail||data.error_description||data.message||`Provider returned ${response.status}`);err.status=response.status;throw err;}return data; }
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
function requireProvider(name) { if(name==='spotify'&& !process.env.SPOTIFY_CLIENT_ID)throw new Error('Add Spotify client credentials to .env first.');if(name==='google'&&(!process.env.GOOGLE_CLIENT_ID||!process.env.GOOGLE_CLIENT_SECRET))throw new Error('Add Google OAuth credentials to .env first.');if(name==='apple'&&!appleConfigured())throw new Error('Configure Apple Music developer credentials in .env first.'); }
function safeRedirect(uri, fallback) { return uri || fallback; }
function tokenValid(token) { return token&&token.accessToken&&token.expiresAt>Date.now()+30000; }
async function refreshSpotify(session) {
  const t=session.tokens.spotify;if(tokenValid(t))return t.accessToken;
  if(t?.refreshToken){const data=await jsonFetch('https://accounts.spotify.com/api/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:t.refreshToken,client_id:process.env.SPOTIFY_CLIENT_ID})});t.accessToken=data.access_token;t.expiresAt=Date.now()+data.expires_in*1000;if(data.refresh_token)t.refreshToken=data.refresh_token;return t.accessToken;}
  throw new Error('Connect Spotify to continue.');
}
async function refreshGoogle(session) {
  const t=session.tokens.google;if(tokenValid(t))return t.accessToken;
  if(t?.refreshToken){const data=await jsonFetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:t.refreshToken,client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET})});t.accessToken=data.access_token;t.expiresAt=Date.now()+data.expires_in*1000;return t.accessToken;}
  throw new Error('Connect YouTube to continue.');
}
async function spotifyApi(session,endpoint,options={}) { const token=await refreshSpotify(session);return jsonFetch(`https://api.spotify.com/v1${endpoint}`,{...options,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',...options.headers}}); }
async function googleApi(session,endpoint,params={}) { const token=await refreshGoogle(session);const url=new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);for(const [k,v] of Object.entries(params))if(v!==undefined&&v!==null)url.searchParams.set(k,String(v));return jsonFetch(url,{headers:{Authorization:`Bearer ${token}`}}); }
async function youtubePlaylistItems(session,playlistId) {
  const items=[];let pageToken;
  do {const data=await googleApi(session,'playlistItems',{part:'snippet,contentDetails',playlistId,maxResults:50,pageToken});for(const item of data.items||[]){const title=item.snippet?.title;if(!title||title==='Deleted video'||title==='Private video')continue;const videoId=item.contentDetails?.videoId||item.id;items.push({id:videoId,videoId,title,artist:item.snippet?.videoOwnerChannelTitle||'',position:item.snippet?.position??items.length});}pageToken=data.nextPageToken;} while(pageToken&&items.length<500);
  return items;
}
async function spotifySearch(session,source) {
  const query=[`track:${source.title}`,source.artist?`artist:${source.artist}`:''].filter(Boolean).join(' ');
  const data=await spotifyApi(session,`/search?q=${encodeURIComponent(query)}&type=track&limit=5`);let tracks=data.tracks?.items||[];
  if(!tracks.length&&source.artist){const fallback=await spotifyApi(session,`/search?q=${encodeURIComponent(`track:${source.title}`)}&type=track&limit=5`);tracks=fallback.tracks?.items||[];}
  return tracks.map(t=>({id:t.id,uri:t.uri,title:t.name,artist:(t.artists||[]).map(a=>a.name).join(', '),album:t.album?.name,url:t.external_urls?.spotify}));
}
async function appleSearch(session,source) {
  const storefront=session.accounts?.appleStorefront||appleConfig().storefront;const term=[source.title,source.artist].filter(Boolean).join(' ');const query=new URLSearchParams({term,types:'songs',limit:'5'});const data=await appleApi(session,`/v1/catalog/${encodeURIComponent(storefront)}/search?${query}`);return (data.results?.songs?.data||[]).map(song=>({id:song.id,uri:`apple:song:${song.id}`,title:song.attributes?.name||'Unknown title',artist:song.attributes?.artistName||'Unknown artist',album:song.attributes?.albumName||'',url:song.attributes?.url||null}));
}
function saveImportedPlaylist(session,source,title,tracks) {
  session.importedPlaylists ||= new Map();const playlistId=`${source}-${random(9)}`;const normalized=tracks.slice(0,500).map((track,index)=>({id:track.videoId||`${source}_${index+1}`,videoId:track.videoId||`${source}_${index+1}`,title:String(track.title||'').slice(0,300),artist:String(track.artist||'').slice(0,200),duration:track.duration||'',position:index})).filter(track=>track.title);
  session.importedPlaylists.set(playlistId,{source,title,tracks:normalized});return {id:playlistId,title,count:normalized.length,privacy:source==='qq'?'QQ Music':'Imported',source};
}
function getSourcePlaylist(session,source,playlistId) {
  if(source==='youtube')return youtubePlaylistItems(session,playlistId);
  const saved=session.importedPlaylists?.get(playlistId);if(!saved||saved.source!==source)throw new Error('Import this playlist again before continuing.');return Promise.resolve(saved.tracks);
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
function normalize(s){return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function score(source,candidate){const title=normalize(source.title),match=normalize(candidate.title),artist=normalize(source.artist),artists=normalize(candidate.artist);let n=0;if(title&&title===match)n+=3;else if(title&&match&&(title.includes(match)||match.includes(title)))n+=1;if(artist&&artists&&(artist===artists||artist.includes(artists)||artists.includes(artist)))n+=2;return n;}

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,BASE);const session=getSession(req,res);
  try {
    if(url.pathname==='/health')return send(res,200,{ok:true});
    if(url.pathname==='/api/status'&&req.method==='GET')return send(res,200,{youtube:Boolean(session.tokens.google),spotify:Boolean(session.tokens.spotify),apple:Boolean(session.tokens.apple?.userToken),appleConfigured:appleConfigured(),qqConfigured:qqConfigured(),accounts:{youtube:session.tokens.google?'Connected YouTube channel':null,spotify:session.accounts?.spotify||null,apple:session.accounts?.apple||null}});
    if(url.pathname==='/api/ai/status'&&req.method==='GET')return send(res,200,getAIStatus());
    if(url.pathname==='/api/apple/developer-token'&&req.method==='GET')return send(res,200,{developerToken:appleDeveloperToken(),storefront:appleConfig().storefront});
    if(url.pathname==='/auth/apple/connect'&&req.method==='POST'){
      requireProvider('apple');const input=await bodyJson(req);if(typeof input.musicUserToken!=='string'||input.musicUserToken.length<20||input.musicUserToken.length>10000)return send(res,400,{error:'Apple Music did not return a valid user token.'});session.tokens.apple={userToken:input.musicUserToken};try{const storefront=await appleApi(session,'/v1/me/storefront',{},true);session.accounts={...session.accounts,apple:'Connected Apple Music account',appleStorefront:storefront.data?.[0]?.id||appleConfig().storefront};}catch(error){delete session.tokens.apple;throw error;}return send(res,200,{ok:true,account:session.accounts.apple,storefront:session.accounts.appleStorefront});
    }
    if(url.pathname==='/auth/spotify/start'){
      requireProvider('spotify');const state=random(24),verifier=random(48);session.oauth.spotify={state,verifier};const challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
      const auth=new URL('https://accounts.spotify.com/authorize');Object.entries({client_id:process.env.SPOTIFY_CLIENT_ID,response_type:'code',redirect_uri:safeRedirect(process.env.SPOTIFY_REDIRECT_URI,`${BASE}/auth/spotify/callback`),scope:'playlist-modify-private',state,code_challenge_method:'S256',code_challenge:challenge}).forEach(([k,v])=>auth.searchParams.set(k,v));return redirect(res,auth.toString());
    }
    if(url.pathname==='/auth/google/start'){
      requireProvider('google');const state=random(24);session.oauth.google={state};const auth=new URL('https://accounts.google.com/o/oauth2/v2/auth');Object.entries({client_id:process.env.GOOGLE_CLIENT_ID,response_type:'code',redirect_uri:safeRedirect(process.env.GOOGLE_REDIRECT_URI,`${BASE}/auth/google/callback`),scope:'https://www.googleapis.com/auth/youtube.readonly',access_type:'offline',include_granted_scopes:'true',state}).forEach(([k,v])=>auth.searchParams.set(k,v));return redirect(res,auth.toString());
    }
    if(url.pathname.startsWith('/auth/')&&url.pathname.endsWith('/callback')){
      const provider=url.pathname.includes('spotify')?'spotify':'google';const pending=session.oauth[provider];if(!pending||url.searchParams.get('state')!==pending.state)return send(res,400,{error:'OAuth state did not match. Start sign-in again.'});if(url.searchParams.has('error'))return redirect(res,`/?auth=${provider}-cancelled`);
      const redirectUri=safeRedirect(process.env[provider==='spotify'?'SPOTIFY_REDIRECT_URI':'GOOGLE_REDIRECT_URI'],`${BASE}/auth/${provider}/callback`);const params={grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:redirectUri};let authHeader;
      if(provider==='spotify'){params.client_id=process.env.SPOTIFY_CLIENT_ID;params.code_verifier=pending.verifier;}else{params.client_id=process.env.GOOGLE_CLIENT_ID;params.client_secret=process.env.GOOGLE_CLIENT_SECRET;}
      const token=await jsonFetch(provider==='spotify'?'https://accounts.spotify.com/api/token':'https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...(authHeader?{Authorization:authHeader}:{})},body:new URLSearchParams(params)});
      session.tokens[provider==='spotify'?'spotify':'google']={accessToken:token.access_token,refreshToken:token.refresh_token||session.tokens[provider==='spotify'?'spotify':'google']?.refreshToken,expiresAt:Date.now()+token.expires_in*1000};session.oauth[provider]=null;
      if(provider==='spotify'){session.accounts={...session.accounts,spotify:'Connected Spotify account'};}else{const me=await googleApi(session,'channels',{part:'snippet',mine:true});session.accounts={...session.accounts,youtube:me.items?.[0]?.snippet?.title||'Connected YouTube channel'};}
      return redirect(res,`/?connected=${provider}`);
    }
    if(url.pathname==='/auth/logout'&&req.method==='POST'){
      const input=await bodyJson(req);const key=input.provider==='youtube'?'google':input.provider==='apple'?'apple':'spotify';delete session.tokens[key];if(session.accounts){delete session.accounts[input.provider];if(input.provider==='apple')delete session.accounts.appleStorefront;}return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/youtube/playlists'&&req.method==='GET'){
      const out=[];let pageToken;do{const data=await googleApi(session,'playlists',{part:'snippet,contentDetails,status',mine:true,maxResults:50,pageToken});out.push(...(data.items||[]).map(p=>({id:p.id,title:p.snippet?.title||'Untitled playlist',description:p.snippet?.description||'',count:p.contentDetails?.itemCount||0,privacy:p.status?.privacyStatus||'private',image:p.snippet?.thumbnails?.medium?.url||p.snippet?.thumbnails?.default?.url||''})));pageToken=data.nextPageToken;}while(pageToken&&out.length<200);return send(res,200,{playlists:out});
    }
    if(url.pathname==='/api/qq/playlist'&&req.method==='POST'){
      const input=await bodyJson(req);const dissId=parseQqPlaylistId(input.url);if(!dissId)return send(res,400,{error:'Paste a QQ Music playlist link or its numeric playlist ID.'});const result=await fetchQqPlaylist(dissId);if(!result.tracks.length)return send(res,404,{error:'QQ Music returned no readable tracks for this playlist.'});const playlist=saveImportedPlaylist(session,'qq',result.title,result.tracks);return send(res,200,{playlist});
    }
    if(url.pathname==='/api/import/netease'&&req.method==='POST'){
      const input=await bodyJson(req);const tracks=parseManualTrackList(input.tracks);if(!tracks.length)return send(res,400,{error:'Paste at least one track. Use one “Title - Artist” row or tab-separated Title and Artist columns per line.'});const title=String(input.title||'NetEase Cloud Music playlist').trim().slice(0,120)||'Imported playlist';const playlist=saveImportedPlaylist(session,'netease',title,tracks);return send(res,200,{playlist});
    }
    if(url.pathname==='/api/match'&&req.method==='POST'){
      const input=await bodyJson(req);const destination=input.destination==='apple'?'apple':'spotify';const sourceProvider=['qq','netease'].includes(input.source)?input.source:'youtube';if(typeof input.playlistId!=='string'||input.playlistId.length>200)return send(res,400,{error:'Choose a valid playlist.'});if(destination==='apple'&&!session.tokens.apple?.userToken)return send(res,401,{error:'Connect Apple Music before searching its catalog.'});let source=await getSourcePlaylist(session,sourceProvider,input.playlistId);if(Array.isArray(input.trackIds)){const requested=[...new Set(input.trackIds.filter(id=>typeof id==='string'))];const available=new Set(source.map(track=>track.videoId));if(!requested.length||requested.some(id=>!available.has(id)))return send(res,400,{error:'One or more selected tracks are no longer in this playlist.'});const selected=new Set(requested);source=source.filter(track=>selected.has(track.videoId));}if(!source.length)return send(res,200,{title:input.title||'Playlist',destination,source:sourceProvider,tracks:[],matched:0,unmatched:0});
      const tracks=[];for(const track of source){const candidates=destination==='apple'?await appleSearch(session,track):await spotifySearch(session,track);const ranked=candidates.map(candidate=>({...candidate,score:score(track,candidate)})).sort((a,b)=>b.score-a.score);const best=ranked[0];tracks.push({...track,match:best&&best.score>=5?best:null,candidates:ranked});}
      return send(res,200,{title:input.title||'Music playlist',destination,source:sourceProvider,tracks,matched:tracks.filter(t=>t.match).length,unmatched:tracks.filter(t=>!t.match).length});
    }
    if(url.pathname==='/api/ai/suggest'&&req.method==='POST'){
      const input=await bodyJson(req);const sourceProvider=['qq','netease'].includes(input.source)?input.source:'youtube';if(typeof input.playlistId!=='string'||input.playlistId.length>200)return send(res,400,{error:'Choose a valid playlist.'});if(typeof input.request==='string'&&input.request.length>1000)return send(res,400,{error:'Keep the playlist request under 1,000 characters.'});const source=await getSourcePlaylist(session,sourceProvider,input.playlistId);if(!source.length)return send(res,400,{error:'This playlist has no available tracks to analyze.'});const title=String(input.title||'Music playlist').slice(0,120);const plan=await buildPlaylistPlan(source,String(input.request||'').trim(),title);const ai=getAIStatus();return send(res,200,{...plan,sourceTracks:source,source:sourceProvider,provider:ai.provider,model:ai.model,sourcePlaylist:title});
    }
    if(url.pathname==='/api/transfer'&&req.method==='POST'){
      const input=await bodyJson(req);const destination=input.destination==='apple'?'apple':'spotify';const name=String(input.name||'').trim().slice(0,100);const validUri=destination==='apple'?/^apple:song:[A-Za-z0-9.-]+$/:/^spotify:track:[A-Za-z0-9]+$/;const uris=[...new Set((Array.isArray(input.uris)?input.uris:[]).filter(uri=>typeof uri==='string'&&validUri.test(uri)))];if(!name)return send(res,400,{error:'Playlist name is required.'});if(!uris.length)return send(res,400,{error:'Select at least one matched song.'});
      if(destination==='spotify'){
        const created=await spotifyApi(session,'/me/playlists',{method:'POST',body:JSON.stringify({name,description:'Transferred with migrate. Track matches were reviewed in migrate.',public:false})});
        if(!created.id)throw new Error('Spotify did not return the new playlist ID.');
        // Reapply the private setting explicitly before adding tracks. Spotify has
        // occasionally surfaced a newly created playlist as public in the client
        // even when the create request included public:false.
        await spotifyApi(session,`/playlists/${encodeURIComponent(created.id)}`,{method:'PUT',body:JSON.stringify({public:false})});
        for(let i=0;i<uris.length;i+=100)await spotifyApi(session,`/playlists/${created.id}/items`,{method:'POST',body:JSON.stringify({uris:uris.slice(i,i+100)})});
        return send(res,200,{ok:true,name:created.name,count:uris.length,privacy:'private',url:created.external_urls?.spotify||null});
      }
      if(!session.tokens.apple?.userToken)return send(res,401,{error:'Connect Apple Music before creating a playlist.'});const appleIds=uris.map(uri=>uri.slice('apple:song:'.length));const created=await appleApi(session,'/v1/me/library/playlists',{method:'POST',body:JSON.stringify({attributes:{name,description:'Transferred with migrate. Track matches were reviewed in migrate.',isPublic:false},relationships:{tracks:{data:appleIds.map(id=>({id,type:'songs'}))}}})},true);const playlist=created.data?.[0];return send(res,200,{ok:true,name:playlist?.attributes?.name||name,count:appleIds.length,url:playlist?.attributes?.url||null});
    }
    if(req.method==='GET'){
      const file=url.pathname==='/'?'/index.html':url.pathname;const allowed=new Set(['/index.html','/styles.css','/app.js','/privacy.html','/terms.html']);if(!allowed.has(file))return send(res,404,{error:'Not found'});let body;try{body=fs.readFileSync(path.join(PUBLIC,file.slice(1)));}catch{return send(res,404,{error:'Not found'});}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});return res.end(body);
    }
    return send(res,404,{error:'Not found'});
  } catch(error) {console.error(error);const status=error.status||500;return send(res,status,{error:error.message||'Unexpected server error'});}
});
setInterval(()=>{const cutoff=Date.now()-12*60*60*1000;for(const[id,s]of sessions)if(s.lastSeen<cutoff)sessions.delete(id);},60*60*1000).unref();
server.listen(PORT,'127.0.0.1',()=>console.log(`migrate running at ${BASE}`));
