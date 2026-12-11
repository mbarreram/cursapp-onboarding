(function () {
  'use strict';
  const key = 'micursox_pending_guardian_invitation';
  const ttl = 48 * 60 * 60 * 1000;
  const valid = token => /^[a-f0-9]{64}$/.test(token || '');
  const normalize = email => (email || '').trim().toLowerCase();

  function pending() {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      if (value && valid(value.token) && value.expires > Date.now()) return value;
      localStorage.removeItem(key);
    } catch (_) {}
    return null;
  }

  window.MX_INVITATION_AUTH = Object.freeze({
    save(token) {
      if (!valid(token)) return false;
      localStorage.setItem(key, JSON.stringify({ token, expires: Date.now() + ttl }));
      return true;
    },
    read: () => pending()?.token ?? null,
    clear(token) {
      if (pending()?.token === token) localStorage.removeItem(key);
    },
    recordRecovery(email) {
      const value = pending();
      if (value) localStorage.setItem(key, JSON.stringify({ ...value, recoveryEmail: normalize(email) }));
    },
    recoveryMatches(email) {
      const normalized = normalize(email);
      return Boolean(normalized && pending()?.recoveryEmail === normalized);
    },
    preview(token = pending()?.token) {
      if (!valid(token)) return Promise.resolve(null);
      return window.CURSAPP_SUPABASE.request('rpc/mx_guardian_invitation_preview', {
        method: 'POST', cache: 'no-store', body: JSON.stringify({ p_token: token })
      });
    },
    login: '/login.html?invitacion=1',
    resume: '/alumnos.html?invitacion=1'
  });
})();
