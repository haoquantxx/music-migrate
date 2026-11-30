const crypto = require('node:crypto');
const { currentSession } = require('./request-context');

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 72;
const ACCESS_COOKIE = 'mm_at';
const REFRESH_COOKIE = 'mm_rt';
const CSRF_COOKIE = 'mm_csrf';
const GENERIC_SIGNIN = 'Email or password is incorrect.';
const GENERIC_SIGNUP = 'Check your email for a confirmation link. If you already have an account, sign in.';
const GENERIC_FORGOT = 'If an account exists for that email, we sent password reset instructions.';
const AUTH_REQUIRED_MESSAGE = 'Sign up or sign in to save playlists and migrate them.';

const VERIFY_TYPES = new Set(['signup', 'email', 'recovery', 'invite', 'magiclink', 'email_change']);

const DEFAULT_LIMITS = {
  signup: { limit: 5, windowMs: 15 * 60 * 1000 },
  signin: { limit: 10, windowMs: 15 * 60 * 1000 },
  forgot: { limit: 5, windowMs: 15 * 60 * 1000 },
  verify: { limit: 10, windowMs: 15 * 60 * 1000 },
  reset: { limit: 10, windowMs: 15 * 60 * 1000 },
  refresh: { limit: 30, windowMs: 15 * 60 * 1000 },
  exchange: { limit: 10, windowMs: 15 * 60 * 1000 },
};

const PROTECTED = new Set([
  'GET /api/history',
  'POST /api/transfer',
  'POST /api/transfer/rollback',
  'GET /api/checkpoints',
  'POST /api/checkpoints/delete',
  'GET /api/youtube/playlists',
  'GET /api/spotify/playlists',
  'GET /auth/spotify/start',
  'GET /auth/google/start',
  'POST /auth/apple/connect',
  'POST /auth/logout',
  'GET /api/apple/developer-token',
  'POST /api/apple/developer-token',
]);

let fetchOverride = null;

function setFetchForTests(fn) {
  fetchOverride = typeof fn === 'function' ? fn : null;
}

function getFetch() {
  return fetchOverride || global.fetch;
}

function randomToken(size = 32) {
  return crypto.randomBytes(size).toString('base64url');
}

function parseCookies(header = '') {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const trimmed = part.trim();
    if (!trimmed) return;
    const eq = trimmed.indexOf('=');
    const name = eq === -1 ? trimmed : trimmed.slice(0, eq);
    const value = eq === -1 ? '' : trimmed.slice(eq + 1);
    if (name) out[name] = value;
  });
  return out;
}

function timingSafeEqualString(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function clientIp(req) {
  const remote = req.socket?.remoteAddress || 'unknown';
  const trust = process.env.TRUST_PROXY === '1';
  if (!trust) return remote;
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (forwarded && /^[0-9a-fA-F:.]+$/.test(forwarded)) return forwarded;
  return remote;
}

function appBase() {
  return String(process.env.APP_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
}

function serializeCookie(name, value, { maxAge, httpOnly }) {
  const parts = [`${name}=${value}`, 'Path=/', 'SameSite=Lax', 'Secure'];
  if (httpOnly) parts.push('HttpOnly');
  if (typeof maxAge === 'number') parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

function appendCookies(res, cookies) {
  const prev = res.getHeader('Set-Cookie');
  const list = prev ? (Array.isArray(prev) ? prev.slice() : [String(prev)]) : [];
  list.push(...cookies.filter(Boolean));
  if (list.length) res.setHeader('Set-Cookie', list);
}

function clearAuthCookies(res) {
  appendCookies(res, [
    serializeCookie(ACCESS_COOKIE, '', { maxAge: 0, httpOnly: true }),
    serializeCookie(REFRESH_COOKIE, '', { maxAge: 0, httpOnly: true }),
  ]);
}

function authConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '').trim();
  return { url, anonKey, configured: Boolean(url && anonKey) };
}

function accountsConfigured() {
  return authConfig().configured;
}

function limitsFromEnv(overrides = {}) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const signinLimit = Number(process.env.MIGRATE_AUTH_SIGNIN_LIMIT);
  if (Number.isFinite(signinLimit) && signinLimit > 0) limits.signin = { ...limits.signin, limit: signinLimit };
  return limits;
}

function createRateLimiter() {
  const buckets = new Map();
  function consume(key, rule) {
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.start >= rule.windowMs) {
      bucket = { start: now, count: 0, windowMs: rule.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (buckets.size > 5000) {
      for (const [name, value] of buckets) {
        if (now - value.start >= value.windowMs) buckets.delete(name);
      }
    }
    if (bucket.count > rule.limit) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.start + rule.windowMs - now) / 1000)) };
    }
    return { ok: true, retryAfter: 0 };
  }
  return { consume, buckets };
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function publicUser(user) {
  if (!user?.email) return null;
  return { email: String(user.email) };
}

function aiPreferenceOptions(session) {
  if (session?.user) return { preferences: session.user.preferences || '' };
  if (accountsConfigured()) return { preferences: '' };
  return {};
}

function safeNext(value) {
  const raw = String(value || '');
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || raw.includes('://')) return '/';
  return raw;
}

function validEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email || email.length > 254) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '';
  return email;
}

function passwordError(password) {
  const value = String(password || '');
  if (value.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (value.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  return '';
}

async function readJson(req, maxBytes = 20_000) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBytes) {
      const error = new Error('Request too large');
      error.status = 413;
      throw error;
    }
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error('Request could not be read.');
    error.status = 400;
    throw error;
  }
}

function createAuth(options = {}) {
  const store = options.store || null;
  const limiter = createRateLimiter();
  const limits = limitsFromEnv(options.limits || {});

  function limit(req, name) {
    const rule = limits[name] || DEFAULT_LIMITS.signin;
    return limiter.consume(`${name}:${clientIp(req)}`, rule);
  }

  async function authFetch(pathname, { method = 'POST', body, accessToken } = {}) {
    const { url, anonKey, configured } = authConfig();
    if (!configured) {
      const error = new Error('Accounts are not available right now.');
      error.status = 503;
      throw error;
    }
    const headers = { apikey: anonKey, 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    else if (anonKey.split('.').length === 3) headers.Authorization = `Bearer ${anonKey}`;
    const response = await getFetch()(`${url}/auth/v1/${pathname.replace(/^\/+/, '')}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    return { ok: response.ok, status: response.status, data };
  }

  function userFromPayload(payload, accessToken) {
    const user = payload?.user || payload;
    const id = user?.id;
    const email = user?.email || payload?.email || '';
    if (!isUuid(id)) return null;
    return { id, email: String(email || '').toLowerCase(), accessToken: accessToken || '' };
  }

  function sessionCookies(res, session) {
    const access = session?.access_token;
    const refresh = session?.refresh_token;
    const expiresIn = Math.max(60, Math.min(60 * 60 * 24, Number(session?.expires_in) || 3600));
    const cookies = [];
    if (access) cookies.push(serializeCookie(ACCESS_COOKIE, access, { maxAge: expiresIn, httpOnly: true }));
    if (refresh) cookies.push(serializeCookie(REFRESH_COOKIE, refresh, { maxAge: 60 * 60 * 24 * 30, httpOnly: true }));
    appendCookies(res, cookies);
  }

  function rotateCsrf(res) {
    const token = randomToken(32);
    appendCookies(res, [serializeCookie(CSRF_COOKIE, token, { maxAge: 60 * 60 * 24 * 30, httpOnly: false })]);
    return token;
  }

  function ensureCsrf(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[CSRF_COOKIE] && cookies[CSRF_COOKIE].length >= 20) return cookies[CSRF_COOKIE];
    return rotateCsrf(res);
  }

  function csrfOk(req) {
    const cookies = parseCookies(req.headers.cookie);
    const header = String(req.headers['x-csrf-token'] || '');
    const cookie = cookies[CSRF_COOKIE] || '';
    return Boolean(cookie) && timingSafeEqualString(header, cookie);
  }

  function needsCsrf(req, url) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
    if (url.pathname.startsWith('/api/auth/')) return true;
    const cookies = parseCookies(req.headers.cookie);
    return Boolean(cookies[ACCESS_COOKIE] || cookies[REFRESH_COOKIE]);
  }

  function clearUserState(session) {
    session.oauth = {};
    session.tokens = {};
    session.accounts = {};
    session.importedPlaylists = new Map();
    session.transferHistory = [];
    session.checkpoints = new Map();
    session.spotifyPlaylistsCache = null;
    session.spotifySearchCache = null;
    session.libraryHydrated = false;
    session.preferencesLoaded = false;
    session.linksLoaded = false;
    session.savedLinks = {};
    delete session.user;
  }

  async function fetchUser(accessToken) {
    if (!accessToken) return null;
    const result = await authFetch('user', { method: 'GET', accessToken });
    if (!result.ok) return null;
    return userFromPayload(result.data, accessToken);
  }

  async function refreshSession(refreshToken) {
    if (!refreshToken) return null;
    const result = await authFetch('token?grant_type=refresh_token', { body: { refresh_token: refreshToken } });
    if (!result.ok || !result.data?.access_token) return null;
    const user = userFromPayload(result.data, result.data.access_token);
    if (!user) return null;
    return { user, session: result.data };
  }

  async function resolveUser(req, res) {
    if (!accountsConfigured()) return null;
    const cookies = parseCookies(req.headers.cookie);
    const access = cookies[ACCESS_COOKIE] || '';
    const refresh = cookies[REFRESH_COOKIE] || '';
    if (!access && !refresh) return null;
    try {
      if (access) {
        const user = await fetchUser(access);
        if (user) return user;
      }
      if (refresh) {
        const renewed = await refreshSession(refresh);
        if (!renewed) {
          clearAuthCookies(res);
          return null;
        }
        sessionCookies(res, renewed.session);
        return renewed.user;
      }
    } catch {
      return null;
    }
    clearAuthCookies(res);
    return null;
  }

  async function bindUser(session, user) {
    if (!session) return;
    if (!user) {
      if (session.boundUserId) clearUserState(session);
      session.boundUserId = null;
      return;
    }
    if (session.boundUserId && session.boundUserId !== user.id) clearUserState(session);
    const same = session.boundUserId === user.id && session.user;
    session.boundUserId = user.id;
    session.user = {
      id: user.id,
      email: user.email,
      accessToken: user.accessToken || '',
      preferences: same ? (session.user.preferences || '') : '',
    };
    if (!store) return;
    if (!session.preferencesLoaded && typeof store.getPreferences === 'function') {
      session.preferencesLoaded = true;
      try {
        session.user.preferences = (await store.getPreferences(session.user)) || '';
      } catch {
        session.user.preferences = '';
      }
    }
    if (!session.linksLoaded && typeof store.listServiceLinks === 'function') {
      session.linksLoaded = true;
      try {
        session.savedLinks = (await store.listServiceLinks(session.user)) || {};
      } catch {
        session.savedLinks = {};
      }
    }
    if (!session.libraryHydrated && typeof store.listPlaylists === 'function') {
      session.libraryHydrated = true;
      try {
        const rows = await store.listPlaylists(session.user);
        session.importedPlaylists ||= new Map();
        for (const row of rows || []) {
          if (row?.id && !session.importedPlaylists.has(row.id)) {
            session.importedPlaylists.set(row.id, { source: row.source, title: row.title, tracks: row.tracks || [] });
          }
        }
      } catch {
        session.libraryHydrated = false;
      }
    }
  }

  function sendAuth(res, send, status, data, extraHeaders = {}) {
    if (status === 429 && extraHeaders['Retry-After']) {
      return send(res, status, data, { 'Retry-After': String(extraHeaders['Retry-After']) });
    }
    return send(res, status, data);
  }

  async function handleSignup(req, res, send) {
    const gate = limit(req, 'signup');
    if (!gate.ok) return sendAuth(res, send, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' }, { 'Retry-After': gate.retryAfter });
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const input = await readJson(req);
    const email = validEmail(input.email);
    if (!email) return send(res, 400, { error: 'Enter a valid email address.' });
    const passwordProblem = passwordError(input.password);
    if (passwordProblem) return send(res, 400, { error: passwordProblem });
    const redirectTo = `${appBase()}/auth.html`;
    const result = await authFetch(`signup?redirect_to=${encodeURIComponent(redirectTo)}`, {
      body: { email, password: String(input.password) },
    });
    const accessToken = result.data?.access_token || result.data?.session?.access_token;
    if (result.ok && accessToken) {
      const user = userFromPayload(result.data.user ? result.data : { user: result.data.user || result.data, access_token: accessToken }, accessToken);
      const sessionPayload = result.data.access_token ? result.data : result.data.session;
      if (user && sessionPayload?.access_token) {
        sessionCookies(res, sessionPayload);
        const csrfToken = rotateCsrf(res);
        const active = currentSession();
        if (active) await bindUser(active, { ...user, accessToken: sessionPayload.access_token });
        return send(res, 200, { ok: true, confirmationRequired: false, user: publicUser(user), csrfToken });
      }
    }
    if (result.status >= 500) return send(res, 503, { error: 'Accounts are not available right now.' });
    return send(res, 200, { ok: true, confirmationRequired: true, message: GENERIC_SIGNUP });
  }

  async function handleSignin(req, res, send) {
    const gate = limit(req, 'signin');
    if (!gate.ok) return sendAuth(res, send, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' }, { 'Retry-After': gate.retryAfter });
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const input = await readJson(req);
    const email = validEmail(input.email);
    const passwordProblem = passwordError(input.password);
    if (!email || passwordProblem) return send(res, 400, { error: GENERIC_SIGNIN });
    const result = await authFetch('token?grant_type=password', { body: { email, password: String(input.password) } });
    if (!result.ok || !result.data?.access_token) {
      if (result.status >= 500) return send(res, 503, { error: 'Accounts are not available right now.' });
      if (result.status === 429) return send(res, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' });
      return send(res, 401, { error: GENERIC_SIGNIN });
    }
    const user = userFromPayload(result.data, result.data.access_token);
    if (!user) return send(res, 401, { error: GENERIC_SIGNIN });
    sessionCookies(res, result.data);
    const csrfToken = rotateCsrf(res);
    const active = currentSession();
    if (active) await bindUser(active, user);
    return send(res, 200, { ok: true, user: publicUser(user), csrfToken });
  }

  async function handleSignout(req, res, send) {
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[ACCESS_COOKIE] && accountsConfigured()) {
      try {
        await authFetch('logout?scope=local', { accessToken: cookies[ACCESS_COOKIE], body: {} });
      } catch { /* still clear the browser session */ }
    }
    clearAuthCookies(res);
    rotateCsrf(res);
    const active = currentSession();
    if (active) {
      clearUserState(active);
      active.boundUserId = null;
    }
    return send(res, 200, { ok: true, user: null });
  }

  async function handleForgot(req, res, send) {
    const gate = limit(req, 'forgot');
    if (!gate.ok) return sendAuth(res, send, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' }, { 'Retry-After': gate.retryAfter });
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const input = await readJson(req);
    const email = validEmail(input.email);
    if (!email) return send(res, 400, { error: 'Enter a valid email address.' });
    const redirectTo = `${appBase()}/auth.html`;
    const result = await authFetch(`recover?redirect_to=${encodeURIComponent(redirectTo)}`, { body: { email } });
    if (result.status >= 500) return send(res, 503, { error: 'Accounts are not available right now.' });
    if (result.status === 429) return send(res, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' });
    return send(res, 200, { ok: true, message: GENERIC_FORGOT });
  }

  async function handleReset(req, res, send) {
    const gate = limit(req, 'reset');
    if (!gate.ok) return sendAuth(res, send, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' }, { 'Retry-After': gate.retryAfter });
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const active = currentSession();
    const accessToken = active?.user?.accessToken || parseCookies(req.headers.cookie)[ACCESS_COOKIE];
    if (!accessToken) return send(res, 401, { error: 'Open the reset link from your email again.', code: 'AUTH_REQUIRED' });
    const input = await readJson(req);
    const passwordProblem = passwordError(input.password);
    if (passwordProblem) return send(res, 400, { error: passwordProblem });
    const result = await authFetch('user', { method: 'PUT', accessToken, body: { password: String(input.password) } });
    if (!result.ok) {
      if (result.status >= 500) return send(res, 503, { error: 'Accounts are not available right now.' });
      return send(res, 400, { error: 'That reset link is invalid or expired.' });
    }
    return send(res, 200, { ok: true, message: 'Password updated.' });
  }

  async function handleRefresh(req, res, send) {
    const gate = limit(req, 'refresh');
    if (!gate.ok) return sendAuth(res, send, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' }, { 'Retry-After': gate.retryAfter });
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const cookies = parseCookies(req.headers.cookie);
    const renewed = await refreshSession(cookies[REFRESH_COOKIE]);
    if (!renewed) {
      clearAuthCookies(res);
      const active = currentSession();
      if (active) {
        clearUserState(active);
        active.boundUserId = null;
      }
      return send(res, 401, { error: 'Sign in again.', code: 'AUTH_REQUIRED' });
    }
    sessionCookies(res, renewed.session);
    const active = currentSession();
    if (active) await bindUser(active, renewed.user);
    return send(res, 200, { ok: true, user: publicUser(renewed.user) });
  }

  async function handleExchange(req, res, send) {
    const gate = limit(req, 'exchange');
    if (!gate.ok) return sendAuth(res, send, 429, { error: 'Too many attempts. Try again later.', code: 'RATE_LIMIT' }, { 'Retry-After': gate.retryAfter });
    if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
    const input = await readJson(req);
    const accessToken = String(input.accessToken || '');
    const refreshToken = String(input.refreshToken || '');
    if (accessToken.split('.').length !== 3) return send(res, 400, { error: 'That link is invalid or expired.' });
    const user = await fetchUser(accessToken);
    if (!user) return send(res, 400, { error: 'That link is invalid or expired.' });
    sessionCookies(res, { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600 });
    const csrfToken = rotateCsrf(res);
    const active = currentSession();
    if (active) await bindUser(active, user);
    const mode = input.type === 'recovery' ? 'reset' : 'done';
    return send(res, 200, { ok: true, user: publicUser(user), csrfToken, mode });
  }

  async function handleConfirm(req, res, url) {
    const gate = limit(req, 'verify');
    if (!gate.ok) {
      res.writeHead(302, { Location: '/auth.html?mode=signin&error=link', 'Cache-Control': 'no-store' });
      return res.end();
    }
    const tokenHash = String(url.searchParams.get('token_hash') || '');
    const type = String(url.searchParams.get('type') || '');
    if (!VERIFY_TYPES.has(type) || !/^[A-Za-z0-9_-]{16,512}$/.test(tokenHash)) {
      res.writeHead(302, { Location: '/auth.html?mode=signin&error=link', 'Cache-Control': 'no-store' });
      return res.end();
    }
    try {
      const result = await authFetch('verify', { body: { type, token_hash: tokenHash } });
      const accessToken = result.data?.access_token;
      const user = accessToken ? userFromPayload(result.data, accessToken) : null;
      if (!result.ok || !user) {
        res.writeHead(302, { Location: '/auth.html?mode=signin&error=link', 'Cache-Control': 'no-store' });
        return res.end();
      }
      sessionCookies(res, result.data);
      rotateCsrf(res);
      const active = currentSession();
      if (active) await bindUser(active, user);
      const dest = type === 'recovery' ? '/auth.html?mode=reset' : safeNext(url.searchParams.get('next'));
      res.writeHead(302, { Location: dest, 'Cache-Control': 'no-store' });
      return res.end();
    } catch {
      res.writeHead(302, { Location: '/auth.html?mode=signin&error=link', 'Cache-Control': 'no-store' });
      return res.end();
    }
  }

  async function handlePreferences(req, res, url, session, send) {
    if (!session?.user) {
      return send(res, 401, { error: AUTH_REQUIRED_MESSAGE, code: 'AUTH_REQUIRED', guest: true });
    }
    if (req.method === 'GET') return send(res, 200, { preferences: session.user.preferences || '' });
    if (req.method === 'PUT') {
      if (!csrfOk(req)) return send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
      const input = await readJson(req, 12_000);
      if (typeof input.preferences !== 'string') return send(res, 400, { error: 'Preferences must be text.' });
      const text = input.preferences.trim().slice(0, 8000);
      session.user.preferences = text;
      session.preferencesLoaded = true;
      if (store && typeof store.savePreferences === 'function') await store.savePreferences(session.user, text);
      return send(res, 200, { ok: true, preferences: text });
    }
    return send(res, 405, { error: 'Not found' });
  }

  function handleLibrary(res, session, send) {
    if (!session?.user) return send(res, 401, { error: AUTH_REQUIRED_MESSAGE, code: 'AUTH_REQUIRED', guest: true });
    const playlists = [...(session.importedPlaylists?.entries() || [])].map(([id, playlist]) => ({
      id,
      title: playlist.title,
      source: playlist.source,
      count: Array.isArray(playlist.tracks) ? playlist.tracks.length : 0,
    }));
    return send(res, 200, { playlists });
  }

  async function handleSession(req, res, session, send) {
    const csrfToken = ensureCsrf(req, res);
    return send(res, 200, {
      configured: accountsConfigured(),
      user: publicUser(session?.user),
      guest: !session?.user,
      csrfToken,
    });
  }

  async function beforeRoute(req, res, url, session, deps) {
    const send = deps.send;
    try {
      const user = await resolveUser(req, res);
      await bindUser(session, user);
      ensureCsrf(req, res);

      if (url.pathname === '/auth/confirm' && req.method === 'GET') {
        await handleConfirm(req, res, url);
        return true;
      }

      if (url.pathname === '/api/auth/session' && req.method === 'GET') {
        await handleSession(req, res, session, send);
        return true;
      }

      if (url.pathname === '/api/preferences' && (req.method === 'GET' || req.method === 'PUT')) {
        await handlePreferences(req, res, url, session, send);
        return true;
      }

      if (url.pathname === '/api/library' && req.method === 'GET') {
        handleLibrary(res, session, send);
        return true;
      }

      const authPost = {
        '/api/auth/signup': handleSignup,
        '/api/auth/signin': handleSignin,
        '/api/auth/signout': handleSignout,
        '/api/auth/forgot': handleForgot,
        '/api/auth/reset': handleReset,
        '/api/auth/refresh': handleRefresh,
        '/api/auth/exchange': handleExchange,
      };
      if (authPost[url.pathname]) {
        if (req.method !== 'POST') {
          send(res, 405, { error: 'Not found' });
          return true;
        }
        if (!accountsConfigured()) {
          send(res, 503, { error: 'Accounts are not available right now.' });
          return true;
        }
        await authPost[url.pathname](req, res, send);
        return true;
      }

      if (url.pathname.startsWith('/api/auth/')) {
        send(res, 404, { error: 'Not found' });
        return true;
      }

      if (/^\/auth\/(spotify|google)\/callback$/.test(url.pathname) && !session?.user) {
        res.writeHead(302, { Location: '/auth.html?mode=signin&next=/', 'Cache-Control': 'no-store' });
        res.end();
        return true;
      }

      if (needsCsrf(req, url) && !csrfOk(req)) {
        send(res, 403, { error: 'Refresh the page and try again.', code: 'CSRF' });
        return true;
      }

      const key = `${req.method} ${url.pathname}`;
      if (PROTECTED.has(key) && !session?.user) {
        send(res, 401, { error: AUTH_REQUIRED_MESSAGE, code: 'AUTH_REQUIRED', guest: true });
        return true;
      }
      return false;
    } catch (error) {
      const status = error.status || 500;
      send(res, status, { error: status === 400 ? error.message : 'Request could not be completed.' });
      return true;
    }
  }

  async function rememberService(session, provider) {
    if (!session?.user || !store || typeof store.saveServiceLink !== 'function') return false;
    const names = {
      spotify: session.accounts?.spotify || '',
      youtube: session.accounts?.youtube || '',
      apple: session.accounts?.apple || '',
    };
    const externalIds = {
      spotify: session.accounts?.spotifyUserId || '',
      youtube: '',
      apple: '',
    };
    const saved = await store.saveServiceLink(session.user, {
      provider: provider === 'google' ? 'youtube' : provider,
      accountLabel: names[provider === 'google' ? 'youtube' : provider] || '',
      externalId: externalIds[provider === 'google' ? 'youtube' : provider] || '',
    });
    if (saved) {
      session.savedLinks = session.savedLinks || {};
      const key = provider === 'google' ? 'youtube' : provider;
      session.savedLinks[key] = names[key] || key;
    }
    return saved;
  }

  return {
    beforeRoute,
    accountsConfigured,
    aiPreferenceOptions,
    publicUser,
    rememberService,
    MIN_PASSWORD_LENGTH,
    ACCESS_COOKIE,
    REFRESH_COOKIE,
    CSRF_COOKIE,
    AUTH_REQUIRED_MESSAGE,
  };
}

module.exports = {
  createAuth,
  setFetchForTests,
  parseCookies,
  MIN_PASSWORD_LENGTH,
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  CSRF_COOKIE,
  AUTH_REQUIRED_MESSAGE,
  GENERIC_SIGNIN,
  GENERIC_SIGNUP,
  GENERIC_FORGOT,
};
