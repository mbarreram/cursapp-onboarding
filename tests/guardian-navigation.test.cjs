// UI contract: execute the actual unified menu script with synthetic accounts.
// No network, browser credentials, or production records are needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../assets/profile-menu-v4.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function menu(role, { students = [], roles = [], getUser = async () => ({ id: 'synthetic' }), failStudents = false } = {}) {
  const requests = [];
  const listeners = {};
  const nodes = new Map();
  const menuBtn = { setAttribute() {} };
  const slot = { innerHTML: '' };
  const document = {
    body: {
      classList: { contains: name => name === 'cursapp-' + role },
      appendChild(root) { root.isConnected = true; nodes.set(root.id, root); }
    },
    documentElement: {},
    createElement() {
      return { style: {}, setAttribute() {}, appendChild() {}, addEventListener() {},
        querySelector: selector => selector === '[data-mx-account-links]' ? slot : null,
        remove() { this.isConnected = false; nodes.delete(this.id); } };
    },
    getElementById: id => id === 'menuBtn' ? menuBtn : nodes.get(id),
    addEventListener: (event, action) => { listeners[event] = action; }
  };
  const api = {
    getCurrentUser: getUser,
    async request(resource, options) {
      requests.push({ resource, options });
      if (resource === 'rpc/mx_guardian_dashboard_students') {
        if (failStudents) throw Error('unauthorized');
        return students;
      }
      if (resource === 'miembros_curso?usuario_id=eq.synthetic&estado=eq.aprobado&select=rol') {
        return roles.map(rol => ({ rol }));
      }
      throw Error('unexpected resource');
    }
  };
  const context = { document, window: { CURSAPP_SUPABASE: api },
    MutationObserver: class { observe() {} }, Set, Promise, encodeURIComponent,
    localStorage: { getItem: () => null }, console };
  vm.runInNewContext(script, context);
  const open = () => listeners.pointerdown({ target: { closest: () => menuBtn }, preventDefault() {}, stopImmediatePropagation() {} });
  open();
  return { slot, requests, open, document };
}

test('president with a linked student can open Mis alumnos', async () => {
  const { slot, requests } = menu('presidente', { students: [{ member_id: 'child-a' }], roles: ['presidente'] });
  await flush();
  assert.match(slot.innerHTML, /\/alumnos\.html\?elegir=1/);
  assert.doesNotMatch(slot.innerHTML, /Cambiar rol/);
  assert.equal(requests[0].options.cache, 'no-store');
});
test('treasurer with three students sees one selector, not one link per child', async () => {
  const { slot } = menu('tesorero', { students: [{ member_id: 'a' }, { member_id: 'b' }, { member_id: 'c' }], roles: ['tesorero'] });
  await flush();
  assert.equal((slot.innerHTML.match(/Mis alumnos/g) || []).length, 1);
});
test('board-only account has no student menu; two approved board roles can switch', async () => {
  const { slot } = menu('tesorero', { roles: ['presidente', 'tesorero'] });
  await flush();
  assert.doesNotMatch(slot.innerHTML, /Mis alumnos/);
  assert.match(slot.innerHTML, /\/login\.html\?roles=1/);
});
test('guardian with an approved board role can switch even without cached active context', async () => {
  const { slot } = menu('apoderado', { students: [{ member_id: 'a' }], roles: ['apoderado', 'tesorero'] });
  await flush();
  assert.match(slot.innerHTML, /Cambiar rol/);
  assert.doesNotMatch(slot.innerHTML, /Mis alumnos/); // the existing static menu already has it
});
test('guardian without board roles has no role-switch entry', async () => {
  const { slot } = menu('apoderado', { students: [{ member_id: 'a' }], roles: ['apoderado'] });
  await flush();
  assert.equal(slot.innerHTML, '');
});
test('denied student list does not reveal the selector', async () => {
  const { slot } = menu('presidente', { failStudents: true, roles: ['presidente'] });
  await flush();
  assert.equal(slot.innerHTML, '');
});
test('signed-out account makes no membership request', async () => {
  const { slot, requests } = menu('tesorero', { getUser: async () => null });
  await flush();
  assert.deepEqual(requests, []);
  assert.equal(slot.innerHTML, '');
});
test('menu closed before authentication returns is not changed', async () => {
  let resume;
  const { slot, open, requests } = menu('presidente', { getUser: () => new Promise(resolve => { resume = resolve; }),
    students: [{ member_id: 'a' }] });
  open(); // closes the original menu
  resume({ id: 'synthetic' });
  await flush();
  assert.equal(slot.innerHTML, '');
  assert.deepEqual(requests, []);
});
