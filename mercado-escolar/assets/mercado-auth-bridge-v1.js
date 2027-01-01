/* Mercado Escolar: verificar identidad en Supabase antes de cargar cualquier módulo. */
(function () {
  'use strict';
  const root = document.documentElement;
  const status = document.getElementById('marketAuthStatus');
  const target = window.MX_MARKET_RETURN.safe(location.pathname + location.search)
    || '/mercado-escolar/mercado-escolar.html';
  const login = '/login.html?mercado=' + encodeURIComponent(target);
  let verified = null, client = null, started = false, stopped = false, checking = false;
  const read = key => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; } };
  const email = value => String(value || '').trim().toLowerCase();
  function contextMatches(user) {
    const s = read('cursapp_session_v1');
    return !!(s && email(s.email || s.userId) === email(user.email)
      && ['apoderado', 'presidente', 'tesorero'].includes(String(s.currentRole || s.role || '').toLowerCase())
      && (s.courseKey || s.activeCourse));
  }
  function hide(message) {
    verified = null;
    root.removeAttribute('data-market-authorized');
    status.querySelector('p').textContent = message;
  }
  function deny() {
    stopped = true;
    hide('Inicia sesión para acceder a Mercado Escolar.');
    location.replace(login);
  }
  function failure() {
    stopped = true;
    hide('No pudimos validar tu sesión. Revisa tu conexión e inténtalo nuevamente.');
    status.querySelector('button').hidden = false;
  }
  function authError(error) {
    return [400, 401, 403].includes(Number(error?.status)) ||
      ['AuthSessionMissingError', 'AuthInvalidJwtError'].includes(error?.name) ||
      ['session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'bad_jwt'].includes(error?.code);
  }
  async function verify(restore) {
    if (!client) throw new Error('Supabase no disponible');
    const current = await client.auth.getSession();
    if (current.error && !authError(current.error)) throw current.error;
    const sdkSession = current.data?.session;
    const mismatched = sdkSession?.user?.email && !contextMatches(sdkSession.user);
    if (!sdkSession?.access_token || (restore && mismatched)) {
      if (!restore) return null;
      const saved = read(window.CURSAPP_SUPABASE?.authSessionKey || 'cursapp_supabase_auth_session_v1');
      if (!saved?.access_token || !saved?.refresh_token) return null;
      const applied = await client.auth.setSession({access_token: saved.access_token, refresh_token: saved.refresh_token});
      if (applied.error) { if (authError(applied.error)) return null; throw applied.error; }
    }
    // getUser contacts the Auth server; getSession/localStorage alone are not proof.
    const {data, error} = await client.auth.getUser();
    if (error) { if (authError(error)) return null; throw error; }
    const user = data?.user;
    if (!user?.id || !user?.email || user.is_anonymous || !contextMatches(user)) return null;
    return Object.freeze({id: user.id, email: email(user.email)});
  }
  function timed(promise) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Auth timeout')), 12000);
    })]).finally(() => clearTimeout(timer));
  }
  function loadScript(source) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = source; script.async = false;
      script.onload = resolve; script.onerror = reject;
      document.body.appendChild(script);
    });
  }
  async function start() {
    if (started) return;
    started = true;
    try {
      client = window.initCursappSupabase?.() || window.cursappSupabase;
      const user = await timed(verify(true));
      if (!user) return deny();
      if (stopped) return;
      verified = user;
      client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (session?.user?.id && session.user.id !== user.id)) deny();
      });
      for (const item of document.querySelectorAll('script[type="application/x-mx-market"]')) {
        if (stopped) return;
        await loadScript(item.dataset.src);
      }
      if (stopped) return;
      root.setAttribute('data-market-authorized', '');
      // Legacy modules register DOMContentLoaded handlers. Native DOM readiness
      // has already occurred; initialize these newly loaded modules exactly once.
      document.dispatchEvent(new Event('DOMContentLoaded', {bubbles: true}));
    } catch (_) { if (!stopped) failure(); }
  }
  async function recheck() {
    if (!verified || stopped || checking) return;
    checking = true;
    const before = verified;
    root.removeAttribute('data-market-authorized');
    try {
      const user = await timed(verify(false));
      if (stopped) return;
      if (!user || user.id !== before.id) return deny();
      verified = user;
      root.setAttribute('data-market-authorized', '');
    } catch (_) { if (!stopped) failure(); }
    finally { checking = false; }
  }
  window.MX_MARKET_AUTH = Object.freeze({user: () => verified});
  status.querySelector('a[data-market-login]').href = login;
  status.querySelector('button').addEventListener('click', () => location.reload());
  window.addEventListener('pageshow', event => { if (event.persisted) recheck(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (verified) root.removeAttribute('data-market-authorized'); }
    else recheck();
  });
  window.addEventListener('storage', event => {
    if (verified && (event.key === null || ['cursapp_session_v1', window.CURSAPP_SUPABASE?.authSessionKey, window.CURSAPP_SUPABASE?.sdkStorageKey].includes(event.key))) {
      if (!contextMatches(verified)) deny();
      else recheck();
    }
  });
  document.addEventListener('DOMContentLoaded', start, {once:true});
})();
