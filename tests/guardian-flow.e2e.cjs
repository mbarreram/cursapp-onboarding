// Run against the disposable Auth/PostgREST fixture described in the test guide.
const assert = require('node:assert/strict');
const { chromium, expect } = require('@playwright/test');

const app = process.env.GUARDIAN_TEST_URL;
const mail = process.env.GUARDIAN_TEST_MAIL_URL;
const password = process.env.GUARDIAN_TEST_PASSWORD;
if (!app || !mail || !password) throw new Error('Set the isolated app, Mailpit URL and test password.');

const id = n => 'b1000000-0000-4000-8000-' + String(n).padStart(12, '0');
const email = n => 'persona' + n + '@example.test';
const selectLabel = 'Alumno, colegio y curso';
const financeLabel = '#cobros';

async function openLogin(page, path, address) {
  await page.goto(app + path);
  await page.getByLabel('Correo', { exact: true }).fill(address);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
}

async function openInvitation(page, url, address) {
  await openLogin(page, new URL(url).hash ? '/alumnos.html' + new URL(url).hash : url, address);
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
  await fresh.goto(newLink);
  await fresh.getByLabel('Correo', { exact: true }).fill(email(10));
  await fresh.getByLabel('Contraseña', { exact: true }).fill(password);
  await fresh.getByRole('button', { name: 'Crear cuenta' }).click();
  if (process.env.GUARDIAN_TEST_AUTOCONFIRM !== 'true') {
    await expect(fresh.getByText('Confirma tu correo', { exact: false })).toBeVisible();
    await fresh.goto(await confirmationAddress(email(10)));
    await openInvitation(fresh, newLink, email(10));
  }
  await fresh.getByRole('button', { name: 'Aceptar vínculo' }).click();
  await expect(fresh.locator(financeLabel)).toContainText('5.300');
  await expect(fresh.locator(financeLabel)).toContainText('2.700');
  await expect(fresh.locator('#guardian-selection')).toContainText('Matías Sintético Importado');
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
  await expect(linked.locator(financeLabel)).toContainText('5.300');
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
  const browser = await chromium.launch({
    executablePath: process.env.GUARDIAN_TEST_CHROMIUM,
    args: ['--no-sandbox']
  });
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

    await expect(stranger.getByText('No tienes alumnos con acceso activo.', { exact: true })).toBeVisible();
    const leftToken = new URLSearchParams(new URL(left).hash.slice(1)).get('invitacion');
    assert.equal((await rpc(stranger, 'accept', { p_token: leftToken })).status, 403);
    assert.equal((await rpc(stranger, 'student_overview', { p_member: id(31) })).status, 403);

    await openInvitation(linked, left, email(7));
    await linked.getByRole('button', { name: 'Aceptar vínculo' }).click();
    await expect(linked.getByText('Vínculo aceptado.')).toBeVisible();
    await expect(linked.locator(financeLabel)).toContainText('Cuota 1');
    await expect(primary.locator(financeLabel)).toContainText('Cuota 1');
    assert.equal(await linked.locator(financeLabel).innerText(), await primary.locator(financeLabel).innerText());
    assert.equal((await rpc(linked, 'accept', { p_token: leftToken })).status, 403);
    assert.equal((await rpc(linked, 'student_overview', { p_member: id(33) })).status, 403);

    await expect(linked.locator('#avisos')).toContainText('Aviso visible');
    await expect(linked.locator('#avisos')).not.toContainText('Oculto');
    await expect(linked.locator('#informes')).toContainText('Informe visible');
    await expect(linked.locator('#informes')).not.toContainText('Borrador');
    const read = linked.getByRole('button', { name: 'Marcar como leída' });
    const unread = await read.count();
    await read.first().click();
    await expect(read).toHaveCount(unread - 1);
    await expect(primary.getByRole('button', { name: 'Marcar como leída' })).toHaveCount(unread);

    await linked.goto(right);
    await linked.getByRole('button', { name: 'Aceptar vínculo' }).click();
    const options = linked.getByLabel(selectLabel).locator('option');
    await expect(options).toHaveCount(3);
    for (const n of [1, 2, 3]) {
      await linked.getByLabel(selectLabel).selectOption(id(30 + n));
      await expect(linked.locator(financeLabel)).toContainText('Cuota ' + n);
      await expect(options.nth(n - 1)).toContainText('Colegio ' + n);
    }
    assert.equal(await linked.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await newcomer.goto(fresh);
    await newcomer.getByLabel('Correo', { exact: true }).fill(email(8));
    await newcomer.getByLabel('Contraseña', { exact: true }).fill(password);
    await newcomer.getByRole('button', { name: 'Crear cuenta' }).click();
    if (process.env.GUARDIAN_TEST_AUTOCONFIRM !== 'true') {
      await expect(newcomer.getByText('Confirma tu correo', { exact: false })).toBeVisible();
      await newcomer.goto(await confirmationAddress(email(8)));
      await openInvitation(newcomer, fresh, email(8));
    }
    await newcomer.getByRole('button', { name: 'Aceptar vínculo' }).click();
    await expect(newcomer.locator(financeLabel)).toContainText('Cuota 2');
    await expect(newcomer.getByLabel(selectLabel).locator('option')).toHaveCount(1);
    assert.equal((await rpc(newcomer, 'student_overview', { p_member: id(31) })).status, 403);

    await president.reload();
    await president.getByLabel(selectLabel).selectOption(id(31));
    president.once('dialog', dialog => dialog.accept());
    await president.getByRole('button', { name: 'Revocar vínculo' }).click();
    await expect(president.getByText('Vínculo revocado.')).toBeVisible();
    assert.equal((await rpc(linked, 'student_overview', { p_member: id(31) })).status, 403);
    await linked.getByRole('button', { name: 'Actualizar alumnos' }).click();
    await expect(linked.getByLabel(selectLabel).locator('option')).toHaveCount(2);
    await linked.getByLabel(selectLabel).selectOption(id(33));
    await expect(linked.locator(financeLabel)).toContainText('Cuota 3');
    await primary.reload();
    await expect(primary.locator(financeLabel)).toContainText('Cuota 1');
    await newcomer.reload();
    await expect(newcomer.locator(financeLabel)).toContainText('Cuota 2');

    await legacyLogin(newcomer, email(8));
    await expect(newcomer).toHaveURL(/\/alumnos\.html$/);
    await expect(newcomer.locator(financeLabel)).toContainText('Cuota 2');

    await checkPrimaryFlow(browser, president, otherPresident, linked, stranger);
    console.log('Chromium: imported primary invitations, new and existing accounts, concurrent acceptance, canonical payments and secondary-only revocation passed.');
    await checkLegacyRoles(browser);
    console.log('Chromium: President, Treasurer, Guardian, accent-insensitive search and general invitation passed.');
    console.log('Chromium: email delivery, new and existing accounts, three schools, shared charges, reports, notices, notifications, access denial, individual revocation and legacy role entry passed.');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
