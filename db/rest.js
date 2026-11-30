function quoteFilter(value) {
  const raw = String(value ?? '');
  return encodeURIComponent(`"${raw.replace(/"/g, '""')}"`);
}

function eqFilter(column, value) {
  return `${column}=eq.${quoteFilter(value)}`;
}

function createRest(options = {}) {
  const doFetch = options.fetch || globalThis.fetch;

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

  async function rest(pathname, fetchOpts = {}, actor = null) {
    const { baseUrl, key, anonKey, configured } = getConfig();
    if (!configured) return null;
    const userToken = actor?.accessToken || '';
    const useUser = Boolean(userToken && anonKey);
    const apiKey = useUser ? anonKey : key;
    if (!apiKey) return null;
    const url = `${baseUrl}/rest/v1/${pathname.replace(/^\/+/, '')}`;
    const isJwtKey = apiKey.split('.').length === 3;
    const response = await doFetch(url, {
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

  return { rest, getConfig, eqFilter };
}

module.exports = { createRest, eqFilter, quoteFilter };
