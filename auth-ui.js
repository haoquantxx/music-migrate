(() => {
  const root = document.querySelector('#mm-auth-root');
  const menu = document.querySelector('#mm-account-menu');
  if (!root && !menu) return;

  if (!document.querySelector('link[data-mm-auth]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/auth.css';
    link.dataset.mmAuth = '1';
    document.head.appendChild(link);
  }

  let csrfToken = '';
  let account = null;

  const mode = () => new URLSearchParams(location.search).get('mode') || 'signin';

  function escapeHtml(value = '') {
    return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  async function authFetch(url, options = {}) {
    const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    const method = (options.method || 'GET').toUpperCase();
    if (csrfToken && method !== 'GET' && method !== 'HEAD') headers['X-CSRF-Token'] = csrfToken;
    const response = await fetch(url, { ...options, headers });
    const data = await response.json().catch(() => ({}));
    if (data.csrfToken) csrfToken = data.csrfToken;
    if (!response.ok) {
      const error = new Error(data.error || 'Request could not be completed.');
      error.status = response.status;
      error.code = data.code || '';
      throw error;
    }
    return data;
  }

  function renderMenu() {
    if (!menu) return;
    const nav = menu.closest('.header-nav');
    const staticLinks = nav ? Array.from(nav.querySelectorAll('a[href="/signin"], a[href="/signup"]')) : [];
    if (account?.email) {
      staticLinks.forEach((link) => { link.hidden = true; });
      menu.innerHTML = `<div class="mm-account"><span class="mm-account-email">${escapeHtml(account.email)}</span><button class="mm-account-button is-quiet" type="button" id="mm-signout">Sign out</button></div>`;
      menu.querySelector('#mm-signout').addEventListener('click', signOut);
      return;
    }
    if (staticLinks.length) {
      staticLinks.forEach((link) => { link.hidden = false; });
      menu.innerHTML = '';
      return;
    }
    menu.innerHTML = `<div class="mm-account"><a class="mm-account-link is-quiet" href="/signin">Sign in</a><a class="mm-account-link" href="/signup">Sign up</a></div>`;
  }

  function message(text, kind) {
    if (!text) return '';
    return `<p class="mm-auth-message${kind ? ` is-${kind}` : ''}" role="status">${escapeHtml(text)}</p>`;
  }

  function renderAuth(state = {}) {
    if (!root) return;
    const current = mode();
    const errorCode = new URLSearchParams(location.search).get('error');
    const preset = errorCode === 'link' ? 'That link is invalid or expired. Request a new one.' : '';
    if (account?.email && current !== 'reset') {
      root.innerHTML = `${message(state.text, state.kind)}<h1>Your account</h1><p class="mm-auth-note">${escapeHtml(account.email)}</p><button class="mm-auth-submit" type="button" id="mm-signout-page">Sign out</button><div class="mm-auth-links"><a href="/app">Go to the workspace</a></div>`;
      root.querySelector('#mm-signout-page').addEventListener('click', signOut);
      return;
    }
    if (current === 'signup') {
      root.innerHTML = `${message(state.text || preset, state.kind || (preset ? 'error' : ''))}<h1>Create an account</h1><p class="mm-auth-note">You can import and sort without an account. Sign up to save playlists and migrate them.</p><form class="mm-auth-form" id="mm-auth-form"><label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input name="password" type="password" autocomplete="new-password" minlength="8" required></label><button class="mm-auth-submit" type="submit">Create account</button></form><div class="mm-auth-links"><a href="/signin">Already have an account? Sign in</a></div>`;
    } else if (current === 'forgot') {
      root.innerHTML = `${message(state.text || preset, state.kind || (preset ? 'error' : ''))}<h1>Reset password</h1><p class="mm-auth-note">We will email a reset link if an account exists for that address.</p><form class="mm-auth-form" id="mm-auth-form"><label>Email<input name="email" type="email" autocomplete="email" required></label><button class="mm-auth-submit" type="submit">Send reset link</button></form><div class="mm-auth-links"><a href="/signin">Back to sign in</a></div>`;
    } else if (current === 'reset') {
      root.innerHTML = `${message(state.text || preset, state.kind || (preset ? 'error' : ''))}<h1>Choose a new password</h1><p class="mm-auth-note">${account?.email ? `Updating the password for ${escapeHtml(account.email)}.` : 'Open the link from your email to continue.'}</p><form class="mm-auth-form" id="mm-auth-form"><label>New password<input name="password" type="password" autocomplete="new-password" minlength="8" required></label><button class="mm-auth-submit" type="submit">Update password</button></form>`;
    } else {
      root.innerHTML = `${message(state.text || preset, state.kind || (preset ? 'error' : ''))}<h1>Sign in</h1><p class="mm-auth-note">Use the email and password for your migrate account. Music-service sign-in stays separate.</p><form class="mm-auth-form" id="mm-auth-form"><label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button class="mm-auth-submit" type="submit">Sign in</button></form><div class="mm-auth-links"><a href="/signup">Create an account</a><a href="/auth.html?mode=forgot">Forgot password</a></div>`;
    }
    root.querySelector('#mm-auth-form')?.addEventListener('submit', onSubmit);
  }

  async function signOut() {
    try {
      await authFetch('/api/auth/signout', { method: 'POST', body: '{}' });
    } catch (error) {
      renderAuth({ text: error.message, kind: 'error' });
      return;
    }
    account = null;
    renderMenu();
    if (root) location.href = '/signin';
    else location.reload();
  }

  async function onSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    const body = Object.fromEntries(new FormData(form).entries());
    const current = mode();
    button.disabled = true;
    try {
      if (current === 'signup') {
        const data = await authFetch('/api/auth/signup', { method: 'POST', body: JSON.stringify(body) });
        if (data.user) {
          account = data.user;
          renderMenu();
          location.href = '/';
          return;
        }
        renderAuth({ text: data.message || 'Check your email for a confirmation link.', kind: 'good' });
      } else if (current === 'forgot') {
        const data = await authFetch('/api/auth/forgot', { method: 'POST', body: JSON.stringify(body) });
        renderAuth({ text: data.message, kind: 'good' });
      } else if (current === 'reset') {
        const data = await authFetch('/api/auth/reset', { method: 'POST', body: JSON.stringify(body) });
        renderAuth({ text: data.message || 'Password updated.', kind: 'good' });
      } else {
        const data = await authFetch('/api/auth/signin', { method: 'POST', body: JSON.stringify(body) });
        account = data.user;
        renderMenu();
        const next = new URLSearchParams(location.search).get('next') || '/';
        location.href = next.startsWith('/') && !next.startsWith('//') ? next : '/';
      }
    } catch (error) {
      renderAuth({ text: error.message, kind: 'error' });
    }
  }

  function readHashSession() {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const accessToken = hash.get('access_token');
    if (!accessToken) return null;
    return {
      accessToken,
      refreshToken: hash.get('refresh_token') || '',
      type: hash.get('type') || '',
    };
  }

  async function boot() {
    const session = await authFetch('/api/auth/session');
    account = session.user;
    csrfToken = session.csrfToken || csrfToken;
    const pending = readHashSession();
    if (pending) {
      history.replaceState(null, '', location.pathname + location.search);
      try {
        const exchanged = await authFetch('/api/auth/exchange', { method: 'POST', body: JSON.stringify(pending) });
        account = exchanged.user;
        if (exchanged.mode === 'reset' && !location.search.includes('mode=reset')) {
          location.href = '/auth.html?mode=reset';
          return;
        }
      } catch (error) {
        renderMenu();
        renderAuth({ text: error.message, kind: 'error' });
        return;
      }
    }
    if (session.configured === false && root) {
      renderMenu();
      root.innerHTML = `<h1>Accounts aren't set up on this server yet</h1><p class="mm-auth-note">Add SUPABASE_URL and SUPABASE_ANON_KEY on the server, then reload this page.</p>`;
      return;
    }
    renderMenu();
    renderAuth();
  }

  boot().catch((error) => {
    renderMenu();
    renderAuth({ text: error.message, kind: 'error' });
  });
})();
