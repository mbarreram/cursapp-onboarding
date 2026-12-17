// Run against the disposable Auth/PostgREST fixture described in the test guide.
const assert = require('node:assert/strict');
const { chromium, webkit, expect } = require('@playwright/test');

const app = process.env.GUARDIAN_TEST_URL;
const mail = process.env.GUARDIAN_TEST_MAIL_URL;
const password = process.env.GUARDIAN_TEST_PASSWORD;
if (!app || !mail || !password) throw new Error('Set the isolated app, Mailpit URL and test password.');

const id = n => 'b1000000-0000-4000-8000-' + String(n).padStart(12, '0');
const email = n => 'persona' + n + '@example.test';
const selectLabel = 'Alumno, colegio y curso';
async function dashboard(page, member, title) {
  await expect(page).toHaveURL(/\/apoderado\.html(?:[?#].*)?$/);
  await expect.poll(() => page.evaluate(() => window.MX_GUARDIAN_CONTEXT?.active()?.member_id)).toBe(id(member));
  await page.waitForFunction(() => window.__testDashboardReady === true);
  await page.evaluate(() => window.go('payments'));
  await page.evaluate(() => window.setPayFilter('all'));
  await expect(page.locator('#app')).toContainText(title);
}

async function chooseStudent(page, member) {
  await page.goto(app + '/alumnos.html?elegir=1');
  await page.locator('a[href="/apoderado.html?alumno=' + id(member) + '"]').click();
}

async function openLogin(page, path, address) {
  await page.goto(app + path);
  await expect(page).toHaveURL(/\/login\.html/);
  await page.locator('#username').fill(address);
  await page.locator('#password').fill(password);
  await page.locator('#loginForm button[type=submit]').click();
}

async function startRegistration(page, url, address) {
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Invitación de apoderado' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ya tengo cuenta' })).toBeVisible();
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).click();
  const emailField = page.getByLabel('Correo electrónico');
  await expect(emailField).toHaveValue(address);
  await expect(emailField).not.toBeEditable();
  await page.getByLabel('Nombre y apellido').fill('Apoderada Sintética');
  await page.getByLabel('Teléfono').fill('+56 912345678');
  const pass = page.locator('#guardian-password');
  const repeat = page.locator('#guardian-password-confirm');
  await pass.fill(password);
  await repeat.fill(password + '!');
  await expect(page.getByText('Las contraseñas no coinciden.')).toBeVisible();
  await page.getByRole('button', { name: 'Mostrar contraseña', exact: true }).click();
  await expect(pass).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Ocultar contraseña', exact: true }).click();
  await repeat.fill(password);
  await page.getByLabel('Acepto los').check();
  await page.getByLabel('Acepto la').check();
  await page.getByRole('button', { name: 'Crear cuenta y continuar' }).click();
  if (process.env.GUARDIAN_TEST_AUTOCONFIRM !== 'true') {
    await expect(page.getByText('Si corresponde, recibirás un correo', { exact: false })).toBeVisible();
    await page.goto(await confirmationAddress(address));
  }
  const accept = page.getByRole('button', { name: 'Aceptar vínculo y continuar' });
  await expect(accept).toBeVisible();
  await expect(page.getByLabel('Nombre y apellido')).toHaveValue('Apoderada Sintética');
  await accept.click();
}

async function googleInvitation(page, url, address) {
  await page.route('**/auth/v1/authorize?**', async route => {
    const request = new URL(route.request().url());
    assert.equal(request.searchParams.get('provider'), 'google');
    assert.ok(request.searchParams.get('code_challenge'));
    const callback = new URL(request.searchParams.get('redirect_to'));
    assert.equal(callback.origin, new URL(app).origin);
    assert.equal(callback.hash, '');
    assert.deepEqual([...callback.searchParams.keys()].sort(), ['invitacion', 'oauth']);
    callback.searchParams.set('code', 'synthetic-google-code');
    await route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(callback.href)})</script>`
    });
  });
  await page.route('**/auth/v1/token?grant_type=pkce', async route => {
    if (route.request().postDataJSON().auth_code !== 'synthetic-google-code') return route.continue();
    const session = await page.request.post(app + '/auth/v1/token?grant_type=password', {
      data: { email: address, password }
    });
    assert.ok(session.ok());
    await route.fulfill({ response: session });
  });
  await page.goto(url);
  await page.getByRole('button', { name: 'Crear cuenta', exact: true }).click();
  await page.getByRole('button', { name: 'Continuar con Google' }).click();
  await expect(page.getByRole('button', { name: 'Aceptar vínculo' })).toBeVisible();
}

const inviteSubject = 'Tu invitación de apoderado en MiCursoX';

async function mailFor(address) {
  const listing = await fetch(mail + '/api/v1/messages').then(response => response.json());
  return listing.messages.filter(message => message.To.some(to => to.Address === address));
}

async function issue(page, student, address, kind = 'secondary') {
  const label = kind === 'primary' ? 'apoderado principal' : 'segundo apoderado';
  const prior = new Set((await mailFor(address)).map(message => message.ID));
  await page.getByLabel(selectLabel).selectOption(id(student));
  await page.getByLabel('Correo del ' + label).fill(address);
  await page.getByRole('button', { name: 'Invitar ' + label, exact: true }).click();
  await expect(page.getByText('Invitación pendiente', { exact: false })).toBeVisible();
  let url;
  await expect.poll(async () => {
    const found = (await mailFor(address)).find(message => message.Subject === inviteSubject && !prior.has(message.ID));
    if (!found) return false;
    const message = await fetch(mail + '/api/v1/message/' + found.ID).then(response => response.json());
    assert.match(message.HTML, /Aceptar invitación/);
    assert.match(message.HTML, /48 horas/);
    assert.match(message.HTML, /clicktracking="off"/);
    url = message.Text.match(/https?:\/\/\S+#invitacion=[0-9a-f]{64}/)?.[0];
    return Boolean(url);
  }).toBe(true);
  assert.equal(new URL(url).origin, new URL(app).origin);
  return url;
}

async function rpc(page, name, args = {}) {
  return page.evaluate(async ({ name, args }) => {
    try {
      const data = await window.CURSAPP_SUPABASE.request('rpc/mx_guardian_' + name, {
        method: 'POST',
        body: JSON.stringify(args)
      });
      return { data };
    } catch (error) {
      return { code: error.data?.code, status: error.status };
    }
  }, { name, args });
}

async function edgeInvite(page, member, address, kind = 'secondary') {
  return page.evaluate(async ({ member, address, kind }) => {
    const { error } = await window.CURSAPP_SUPABASE.functions.invoke('guardian-invitation', {
      body: { member_id: member, email: address, kind }
    });
    return error?.status;
  }, { member, address, kind });
}

async function confirmationAddress(recipient) {
  let verificationUrl;
  await expect.poll(async () => {
    const found = (await mailFor(recipient)).find(message => message.Subject !== inviteSubject);
    if (!found) return false;
    const message = await fetch(mail + '/api/v1/message/' + found.ID).then(response => response.json());
    verificationUrl = message.HTML.match(/href="([^"]*\/verify\?[^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
    return Boolean(verificationUrl);
  }).toBe(true);
  return verificationUrl;
}

async function recoverInvitationAccount(page, address) {
  await page.route('**/functions/v1/password-recovery-email', async route => {
    const { email, redirectTo } = route.request().postDataJSON();
    assert.equal(email, address);
    assert.equal(redirectTo, app + '/reset-password.html');
    const sent = await page.request.post(app + '/auth/v1/recover?redirect_to=' + encodeURIComponent(redirectTo), {
      data: { email }
    });
    assert.ok(sent.ok());
    await route.fulfill({ status: 200, json: { ok: true } });
  });
  await expect(page.locator('#username')).toHaveValue(address);
  await page.locator('#forgotPasswordBtn').click();
  await expect(page.locator('#recoveryMessage')).toContainText('recibirás un enlace');
  const recovery = await page.context().newPage();
  await recovery.goto(await confirmationAddress(address));
  await recovery.locator('#newPassword').fill(password + '!');
  await recovery.locator('#confirmPassword').fill(password + '!');
  await recovery.locator('#resetPasswordButton').click();
  await expect(recovery.getByRole('button', { name: 'Aceptar vínculo' })).toBeVisible();
  await recovery.close();
  await page.goto(app + '/alumnos.html?invitacion=1');
  await expect(page.getByRole('button', { name: 'Aceptar vínculo' })).toBeVisible();
}

async function legacyLogin(page, address) {
  await page.goto(app + '/login.html');
  await page.locator('#username').fill(address);
  await page.locator('#password').fill(password);
  await page.locator('form button[type=submit]').click();
}

async function checkLegacyRoles(browser) {
  for (const [account, role, tab] of [
    [4, 'presidente', 'campanas'], [6, 'tesorero', 'conciliacion'], [1, 'apoderado', 'payments']
  ]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === new URL(app).origin) return route.continue();
      return route.abort();
    });
    await legacyLogin(page, email(account));
    if (role === 'presidente') {
      await page.locator('#cursappPickerOverlay [data-pk]').filter({ hasText: 'Colegio 1' }).click();
    }
    await expect(page).toHaveURL(new RegExp('/' + role + '\\.html'));
    await expect(page.locator('.bottomNav [data-tab="' + tab + '"]').first()).toBeAttached();
    await expect.poll(() => page.evaluate(() => {
      return JSON.parse(localStorage.getItem('cursapp_session_v1') || '{}').role;
    })).toBe(role);
    if (role === 'presidente') {
      await page.waitForLoadState('domcontentloaded');
      await page.goto(app + '/apoderados.html');
      const search = page.getByRole('searchbox');
      await expect(page.getByRole('link', { name: 'Administrar vínculos' }).first()).toBeVisible();
      await search.pressSequentially('matias');
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('matias');
      const links = page.getByRole('link', { name: 'Administrar vínculos' });
      await expect(links).toHaveCount(1);
      await expect(links).toHaveAttribute('href', '/gestionar-vinculos.html?member=' + id(34));
      await page.getByRole('button', { name: 'Invitar apoderado', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Invitar apoderado' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Copiar código' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Invitar por WhatsApp' })).toBeVisible();
      await page.getByRole('button', { name: 'Cerrar', exact: true }).first().click();
      await links.click();
      await expect(page.getByLabel(selectLabel)).toHaveValue(id(34));
    }
    await page.close();
  }
}

function tokenFrom(url) {
  return new URLSearchParams(new URL(url).hash.slice(1)).get('invitacion');
}

async function checkPrimaryFlow(browser, president, otherPresident, linked, stranger) {
  const first = await issue(president, 34, email(10), 'primary');
  await expect(president.getByRole('button', { name: 'Invitar segundo apoderado' })).toBeDisabled();
  assert.equal(await edgeInvite(president, id(34), email(2)), 409);
  await president.getByRole('button', { name: 'Cancelar invitación' }).click();
  await expect(president.getByText('Invitación cancelada', { exact: true })).toBeVisible();

  const newLink = await issue(president, 34, email(10), 'primary');
  assert.notEqual(tokenFrom(first), tokenFrom(newLink));
  assert.equal((await rpc(stranger, 'accept', { p_token: tokenFrom(newLink) })).status, 403);
  const fresh = await browser.newPage({ viewport: { width: 320, height: 780 }, isMobile: true });
  await startRegistration(fresh, newLink, email(10));
  await dashboard(fresh, 34, '5.300');
  await expect(fresh.locator('#app')).toContainText('2.700');
  assert.equal(await fresh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal((await rpc(fresh, 'accept', { p_token: tokenFrom(first) })).status, 403);

  const oldLink = await issue(otherPresident, 35, email(7), 'primary');
  const raced = await Promise.all([
    rpc(linked, 'accept', { p_token: tokenFrom(oldLink) }),
    rpc(linked, 'accept', { p_token: tokenFrom(oldLink) })
  ]);
  assert.equal(raced.filter(item => item.data === id(35)).length, 1);
  assert.equal(raced.filter(item => item.status === 403).length, 1);
  await expect.poll(async () => (await rpc(linked, 'student_list')).data.find(item => item.member_id === id(35))?.is_primary).toBe(true);

  await president.reload();
  await president.getByLabel(selectLabel).selectOption(id(34));
  await expect(president.getByText('Cuenta asociada y aprobada')).toBeVisible();
  assert.equal(await edgeInvite(president, id(34), email(2), 'primary'), 409);
  const second = await issue(president, 34, email(7));
  await linked.goto(second);
  await linked.getByRole('button', { name: 'Aceptar vínculo' }).click();
  await dashboard(linked, 34, '5.300');
  assert.deepEqual((await rpc(fresh, 'student_overview', { p_member: id(34) })).data.payments,
    (await rpc(linked, 'student_overview', { p_member: id(34) })).data.payments);
  await president.reload();
  await president.getByLabel(selectLabel).selectOption(id(34));
  president.once('dialog', dialog => dialog.accept());
  await president.getByRole('button', { name: 'Revocar vínculo' }).click();
  await expect(president.getByText('Vínculo revocado.')).toBeVisible();
  assert.equal((await rpc(linked, 'student_overview', { p_member: id(34) })).status, 403);
  assert.equal((await rpc(linked, 'student_overview', { p_member: id(35) })).data.payments[0].id, id(66));
  assert.equal((await rpc(fresh, 'student_overview', { p_member: id(34) })).data.payments.some(p => p.id === id(64)), true);
  await fresh.close();
}

async function main() {
  const engine = process.env.GUARDIAN_TEST_WEBKIT ? webkit : chromium;
  const browser = await engine.launch({
    executablePath: process.env.GUARDIAN_TEST_CHROMIUM,
    args: process.env.GUARDIAN_TEST_WEBKIT ? [] : ['--no-sandbox']
  });
  browser.newPage = async options => {
    const context = await browser.newContext(options);
    await context.addInitScript(() => addEventListener('cursapp:apoderado-ready', () => { window.__testDashboardReady = true; }));
    if (process.env.GUARDIAN_TEST_SDK_PATH) {
      await context.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', route =>
        route.fulfill({ path: process.env.GUARDIAN_TEST_SDK_PATH, contentType: 'text/javascript' }));
    }
    return context.newPage();
  };
  try {
    const president = await browser.newPage();
    const otherPresident = await browser.newPage();
    const primary = await browser.newPage();
    const linked = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const newcomer = await browser.newPage();
    const stranger = await browser.newPage();
    const treasurer = await browser.newPage();

    await Promise.all([
      openLogin(president, '/alumnos.html', email(4)),
      openLogin(otherPresident, '/alumnos.html', email(5)),
      openLogin(primary, '/alumnos.html', email(1)),
      openLogin(treasurer, '/alumnos.html', email(6)),
      openLogin(stranger, '/alumnos.html', email(2))
    ]);

    for (const page of [president, otherPresident, treasurer]) {
      await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
      await page.goto(app + '/gestionar-vinculos.html');
    }
    await expect(president.getByLabel(selectLabel).locator('option')).toHaveCount(3);
    await expect(otherPresident.getByLabel(selectLabel).locator('option')).toHaveCount(2);
    await expect(treasurer.getByText('No hay alumnos disponibles', { exact: false })).toBeVisible();
    assert.equal(await edgeInvite(treasurer, id(31), email(2)), 403);
    assert.equal(await edgeInvite(president, id(33), email(2)), 403);
    assert.equal((await rpc(president, 'invite', { p_member: id(31), p_email: email(2), p_actor: id(4) })).status, 403);

    const left = await issue(president, 31, email(7));
    const right = await issue(otherPresident, 33, email(7));
    const fresh = await issue(president, 32, email(8));

    await expect(stranger.getByText('Aún no tienes alumnos asociados.', { exact: true })).toBeVisible();
    const leftToken = new URLSearchParams(new URL(left).hash.slice(1)).get('invitacion');
    assert.equal((await rpc(stranger, 'accept', { p_token: leftToken })).status, 403);
    assert.equal((await rpc(stranger, 'student_overview', { p_member: id(31) })).status, 403);

    await stranger.goto(left);
    await expect(stranger.getByRole('button', { name: 'Cambiar cuenta' })).toBeVisible();
    await expect(stranger.getByText('Estás usando otra cuenta')).toBeVisible();
    await stranger.getByRole('button', { name: 'Cambiar cuenta' }).click();
    await expect(stranger.getByRole('link', { name: 'Ya tengo cuenta' })).toBeVisible();

    const recoveryLink = await issue(otherPresident, 35, email(2), 'primary');
    await stranger.goto(recoveryLink);
    await stranger.getByRole('link', { name: 'Ya tengo cuenta' }).click();
    await recoverInvitationAccount(stranger, email(2));
    await otherPresident.getByRole('button', { name: 'Cancelar invitación' }).click();
    await expect(otherPresident.getByText('Invitación cancelada', { exact: true })).toBeVisible();
    await googleInvitation(linked, left, email(7));
    await linked.getByRole('button', { name: 'Aceptar vínculo' }).click();
    await dashboard(linked, 31, 'Cuota 1');
    await dashboard(primary, 31, 'Cuota 1');
    assert.deepEqual((await rpc(linked, 'dashboard_payments', { p_member: id(31) })).data,
      (await rpc(primary, 'dashboard_payments', { p_member: id(31) })).data);
    assert.equal((await rpc(linked, 'accept', { p_token: leftToken })).status, 403);
    assert.equal((await rpc(linked, 'dashboard_payments', { p_member: id(33) })).status, 403);
    await expect(linked.locator('body')).toHaveClass(/guardian-linked-dashboard/);
    await expect(linked.getByRole('button', { name: 'Comprobante' }).first()).toBeVisible();
    await linked.getByRole('button', { name: 'Comprobante' }).first().click();
    await expect(linked.locator('#modalRoot')).toContainText('Cuota 1');
    const shared = await rpc(linked, 'student_overview', { p_member: id(31) });
    assert.ok(shared.data.notifications.length);
    const avisos = await linked.evaluate(() =>
      window.CURSAPP_SUPABASE.request('avisos_curso?visible=eq.true&select=titulo'));
    assert.ok(avisos.some(row => row.titulo === 'Aviso visible'));
    const notifications = await linked.evaluate(() => window.CURSAPP_NOTIFICATIONS.refresh());
    const notice = notifications.find(event => event.title === 'Aviso visible');
    assert.ok(notice);
    assert.ok(notifications.some(event => event.title === 'Informe visible'));
    await linked.evaluate(event => window.CURSAPP_NOTIFICATIONS.mark([event]), notice.id);
    assert.ok(await linked.evaluate(event => window.CURSAPP_NOTIFICATIONS.getRows()
      .some(row => row.id === event && row.is_read), notice.id));
    await expect.poll(() => linked.evaluate(() => window.MICURSOX_APO_REPORTS_STATE?.reports
      .some(report => report.title === 'Informe visible'))).toBe(true);
    await linked.goto(app + '/pizarron.html');
    await expect(linked.locator('#pzCourse')).toContainText('Colegio 1');

    await linked.goto(right);
    await linked.getByRole('button', { name: 'Aceptar vínculo' }).click();
    await dashboard(linked, 33, 'Cuota 3');
    await linked.locator('#menuBtn').click();
    await linked.getByRole('button', { name: /Mis alumnos/ }).click();
    await expect(linked).toHaveURL(/\/alumnos\.html\?elegir=1$/);
    const cards = linked.locator('.guardian-student-card');
    await expect(cards).toHaveCount(3);
    for (const n of [1, 2, 3]) {
      await expect(cards.filter({ hasText: 'Alumno ' + n })).toContainText('Colegio ' + n);
      await chooseStudent(linked, 30 + n);
      await dashboard(linked, 30 + n, 'Cuota ' + n);
      await linked.goto(app + '/alumnos.html?elegir=1');
    }
    assert.equal(await linked.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await startRegistration(newcomer, fresh, email(8));
    await dashboard(newcomer, 32, 'Cuota 2');
    await expect(newcomer.getByRole('button', { name: 'Pagar', exact: true })).toHaveCount(0);
    assert.equal((await rpc(newcomer, 'student_overview', { p_member: id(31) })).status, 403);

    await president.reload();
    await president.getByLabel(selectLabel).selectOption(id(31));
    president.once('dialog', dialog => dialog.accept());
    await president.getByRole('button', { name: 'Revocar vínculo' }).click();
    await expect(president.getByText('Vínculo revocado.')).toBeVisible();
    assert.equal((await rpc(linked, 'student_overview', { p_member: id(31) })).status, 403);
    await linked.goto(app + '/apoderado.html?alumno=' + id(31));
    await expect(linked).toHaveURL(/\/alumnos\.html\?elegir=1$/);
    await expect(linked.locator('.guardian-student-card')).toHaveCount(2);
    await chooseStudent(linked, 33);
    await dashboard(linked, 33, 'Cuota 3');
    await primary.reload();
    await dashboard(primary, 31, 'Cuota 1');
    await newcomer.reload();
    await dashboard(newcomer, 32, 'Cuota 2');

    await legacyLogin(newcomer, email(8));
    await dashboard(newcomer, 32, 'Cuota 2');

    await checkPrimaryFlow(browser, president, otherPresident, linked, stranger);
    await chooseStudent(linked, 35);
    await dashboard(linked, 35, '1.900');
    await linked.locator('#menuBtn').click();
    await linked.getByRole('button', { name: /Cambiar rol/ }).click();
    await expect(linked).toHaveURL(/\/tesorero\.html/);
    await expect(linked.locator('.bottomNav [data-tab="conciliacion"]').first()).toBeAttached();
    await linked.locator('#menuBtn').click();
    await linked.getByRole('button', { name: 'Mis alumnos', exact: true }).click();
    await expect(linked).toHaveURL(/\/alumnos\.html\?elegir=1$/);
    await expect(linked.getByRole('link', {name: 'Volver a la directiva'})).toBeVisible();
    await linked.getByRole('link', {name: 'Volver a la directiva'}).click();
    await expect(linked).toHaveURL(/\/tesorero\.html/);
    await linked.locator('#menuBtn').click();
    await linked.getByRole('button', { name: 'Mis alumnos', exact: true }).click();
    await linked.locator('a[href="/apoderado.html?alumno=' + id(35) + '"]').click();
    await dashboard(linked, 35, '1.900');
    console.log(engine.name() + ': mixed primary, secondary and treasurer roles retained; bidirectional navigation passed.');

    const traditional = await browser.newPage();
    await traditional.goto(app + '/login.html');
    await traditional.getByRole('link', { name: /Soy apoderado/ }).click();
    await expect(traditional).toHaveURL(/\/onboarding\/dashboard\.html\?mode=apoderado/);
    await traditional.close();

    console.log(engine.name() + ': imported primary invitations, new and existing accounts, concurrent acceptance, canonical payments and secondary-only revocation passed.');
    if (!process.env.GUARDIAN_TEST_INVITATION_ONLY) {
      await checkLegacyRoles(browser);
      console.log(engine.name() + ': President, Treasurer, Guardian, accent-insensitive search and general invitation passed.');
    }
    console.log(engine.name() + ': email delivery, new and existing accounts, three schools, shared charges, access denial, individual revocation passed.');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
