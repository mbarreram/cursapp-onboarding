/* Navigation intent only: never use it to grant access. */
(function () {
  'use strict';
  const key = 'mx_market_return_v1';
  const market = '/mercado-escolar/mercado-escolar.html';
  const detail = '/mercado-escolar/publicacion.html';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function safe(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
    try {
      const url = new URL(value, location.origin);
      if (url.origin !== location.origin) return null;
      if (url.pathname === market || url.pathname === market.replace(/\.html$/, '')) {
        const boost = url.searchParams.get('boost');
        return market + (uuid.test(boost || '') ? '?boost=' + encodeURIComponent(boost) : '');
      }
      if (url.pathname === detail || url.pathname === detail.replace(/\.html$/, '')) {
        const id = url.searchParams.get('id');
        return uuid.test(id || '') ? detail + '?id=' + encodeURIComponent(id) : market;
      }
    } catch (_) {}
    return null;
  }
  function remember() {
    const target = safe(new URLSearchParams(location.search).get('mercado'));
    try { if (target) sessionStorage.setItem(key, target); else sessionStorage.removeItem(key); } catch (_) {}
  }
  function consume() {
    try { const target = safe(sessionStorage.getItem(key)); sessionStorage.removeItem(key); return target; } catch (_) { return null; }
  }
  window.MX_MARKET_RETURN = Object.freeze({safe, remember, consume});
})();
