(function () {
  'use strict';

  const api = window.CURSAPP_SUPABASE;
  const main = document.querySelector('#guardian-main');
  const status = document.querySelector('#guardian-status');
  const signout = document.querySelector('#guardian-signout');
  const managing = document.body.dataset.guardianPage === 'manage';
  const currency = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' });
  const authHeaders = { apikey: api.publishableKey, 'Content-Type': 'application/json' };
  let token;
  let user;
  let selected;
  let requestNumber = 0;
  let authRequestNumber = 0;

  function takeInvitation() {
    if (managing) return false;
    const incoming = new URLSearchParams(location.hash.slice(1)).get('invitacion');
    if (!incoming) return false;
    token = incoming;
    history.replaceState(null, '', location.pathname + location.search);
    return true;
  }

  function rpc(name, args = {}) {
    return api.request('rpc/mx_guardian_' + name, { method: 'POST', cache: 'no-store', body: JSON.stringify(args) });
  }

  function node(tag, text, attributes = {}) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
    return el;
  }

  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle('guardian-error', error);
  }

  function errorMessage(error) {
    const trusted = ['22023', '23505', '42501'].includes(error.data?.code);
    message(trusted ? error.message : 'No pudimos completar la solicitud. Intenta nuevamente.', true);
  }

  function button(text, action) {
    const el = node('button', text, { type: 'button', class: 'btn ghost' });
    el.addEventListener('click', () => busy(el, action));
    return el;
  }

  async function busy(control, action) {
    control.disabled = true;
    message('');
    try {
      await action();
    } catch (error) {
      errorMessage(error);
    } finally {
      control.disabled = false;
    }
  }

  function field(label, attributes, tag = 'input') {
    const input = node(tag, null, attributes);
    const wrapper = node('label', label);
    wrapper.append(input);
    return [wrapper, input];
  }

  function displayDate(value) {
    if (!value) return '';
    const date = new Date(value.length === 10 ? value + 'T12:00:00' : value);
    return Number.isNaN(date.valueOf()) ? '' : date.toLocaleDateString('es-CL');
  }

  function studentLabel(student) {
    return [...new Set([student.student_name, student.school_name, student.course_name].filter(Boolean))].join(' · ');
  }

  function title(text) {
    document.querySelector('#guardian-title').textContent = text;
    document.title = text + ' · MiCursoX';
  }

  async function authenticate(path, values) {
    const response = await fetch(api.url + '/auth/v1/' + path, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(values)
    });
    if (!response.ok) throw new Error('Auth request failed');
    return response.json();
  }

  function rememberSession(session) {
    // Use the app's existing Auth session key. Student and invite state stays in memory.
    localStorage.setItem(api.authSessionKey, JSON.stringify(session));
  }

  function loginForm() {
    title(token ? 'Invitación de apoderado' : 'Mis alumnos');
    const form = node('form', null, { class: 'card guardian-form' });
    const [emailLabel, email] = field('Correo', { type: 'email', required: '', autocomplete: 'email' });
    const [passwordLabel, password] = field('Contraseña', {
      type: 'password', required: '', autocomplete: 'current-password'
    });
    const submit = node('button', 'Iniciar sesión', { type: 'submit', class: 'btn' });
    const signup = button('Crear cuenta', async () => {
      if (!form.reportValidity()) return;
      if (password.value.length < 8) {
        message('Elige una contraseña de al menos 8 caracteres.', true);
        return;
      }
      try {
        const result = await authenticate('signup', { email: email.value, password: password.value });
        if (result.access_token) {
          rememberSession(result);
          await load();
        } else {
          message('Confirma tu correo y vuelve al enlace original de invitación para iniciar sesión.');
        }
      } catch (_) {
        message('No se pudo crear la cuenta. Si ya tienes una, inicia sesión.', true);
      }
    });
    signup.hidden = !token;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      busy(submit, async () => {
        let session;
        try {
          session = await authenticate('token?grant_type=password', { email: email.value, password: password.value });
        } catch (_) {
          message('Revisa el correo y la contraseña. Si acabas de registrarte, confirma tu correo.', true);
          return;
        }
        rememberSession(session);
        await load();
      });
    });
    form.append(emailLabel, passwordLabel, submit, signup,
      node('a', 'Google u opciones de recuperación', {
        href: '/login.html?alumnos=1', target: '_blank', rel: 'noopener noreferrer'
      }));
    if (token) form.append(node('p', 'Si inicias sesión en otra pestaña, vuelve aquí y comprueba tu sesión.'),
      button('Comprobar sesión', load));
    main.replaceChildren(form);
  }

  function acceptForm() {
    title('Invitación de apoderado');
    const panel = node('section', null, { class: 'card' });
    panel.append(node('p', 'Sesión: ' + user.email),
      button('Aceptar vínculo', async () => {
        const current = token;
        const member = await rpc('accept', { p_token: current });
        if (current !== token) return;
        selected = member;
        token = null;
        await load();
        message('Vínculo aceptado.');
      }));
    main.replaceChildren(panel);
  }

  function manageStudent(student, panel) {
    const body = node('div', null, { class: 'guardian-form' });
    const member = { p_member: student.member_id };
    if (student.link_id) {
      body.append(node('p', 'Vínculo activo · ' + (student.linked_email || 'Segundo apoderado')),
        button('Revocar vínculo', async () => {
          if (!window.confirm('¿Revocar el acceso del segundo apoderado de este alumno?')) return;
          await rpc('revoke', { ...member, p_link: student.link_id });
          await management(student.member_id);
          message('Vínculo revocado.');
        }));
    } else if (student.invitation_id) {
      body.append(node('p', 'Invitación pendiente · ' + student.invited_email + ' · Vence el ' + displayDate(student.expires_at)),
        button('Cancelar invitación', async () => {
          await rpc('cancel', { ...member, p_invitation: student.invitation_id });
          await management(student.member_id);
          message('Invitación cancelada.');
        }));
    } else if (student.can_invite) {
      const form = node('form', null, { class: 'guardian-form' });
      const [emailLabel, email] = field('Correo del segundo apoderado', { type: 'email', required: '', maxlength: '254' });
      const submit = node('button', 'Generar invitación', { type: 'submit', class: 'btn' });
      form.append(emailLabel, submit);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        busy(submit, async () => {
          const recipient = email.value.trim();
          const issued = await rpc('invite', { ...member, p_email: recipient });
          const url = new URL('/alumnos.html', location.origin);
          url.hash = new URLSearchParams({ invitacion: issued }).toString();
          const [linkLabel, link] = field('Enlace de invitación · Válido por 48 horas', { readonly: '' });
          link.value = url.href;
          const actions = node('div', null, { class: 'guardian-actions' });
          actions.append(button('Copiar enlace', async () => {
            link.select();
            if (navigator.clipboard) {
              await navigator.clipboard.writeText(url.href);
              message('Enlace copiado.');
            } else {
              message('El enlace está seleccionado. Usa la opción Copiar de tu navegador.');
            }
          }), node('a', 'Enviar por correo', {
            class: 'btn ghost',
            href: 'mailto:' + encodeURIComponent(recipient) + '?subject=' + encodeURIComponent('Invitación de MiCursoX') +
              '&body=' + encodeURIComponent('Te invito a vincular tu cuenta de apoderado en MiCursoX. Abre este enlace con tu correo de invitación:\n\n' + url.href)
          }));
          body.replaceChildren(linkLabel, actions, button('Listo', () => management(student.member_id)));
          link.focus();
        });
      });
      body.append(form);
    } else {
      body.append(node('p', 'El alumno debe tener un apoderado principal aprobado.'));
    }
    panel.replaceChildren(node('h2', student.student_name || 'Alumno'), body);
  }

  function studentSelector(students, initial, action) {
    const [wrapper, select] = field('Alumno, colegio y curso', {}, 'select');
    for (const student of students) {
      select.append(node('option', studentLabel(student), { value: student.member_id }));
    }
    if (students.some(student => student.member_id === initial)) select.value = initial;
    select.addEventListener('change', () => action(select.value));
    return [wrapper, select];
  }

  async function management(initial) {
    const students = await rpc('manage_list');
    const panel = node('section', null, { class: 'card' });
    if (!students.length) {
      main.replaceChildren(node('p', 'No hay alumnos disponibles para administrar en tus cursos.'));
      return;
    }
    const show = id => manageStudent(students.find(student => student.member_id === id), panel);
    const [selector, select] = studentSelector(students, initial, show);
    main.replaceChildren(selector, panel);
    show(select.value);
  }

  function contentSection(name, id, values, render) {
    const section = node('section', null, { class: 'card', id });
    section.append(node('h2', name));
    if (values.length) {
      const list = node('ul', null, { class: 'guardian-list' });
      for (const value of values) {
        const item = node('li');
        item.append(...render(value));
        list.append(item);
      }
      section.append(list);
    } else {
      section.append(node('p', 'Sin registros.'));
    }
    return section;
  }

  function renderPayments(payments) {
    const states = {
      pagado: 'Pagado', paid: 'Pagado', conciliado: 'Conciliado', pendiente: 'Pendiente',
      parcial: 'Parcial', partial: 'Parcial', vencido: 'Vencido', no_participa: 'No participa',
      'no participa': 'No participa', opted_out: 'No participa', excluido: 'No participa', excluida: 'No participa'
    };
    return contentSection('Cobros, cuotas y pagos', 'cobros', payments, payment => [
      node('h3', payment.title || 'Cuota'),
      node('p', [payment.period, payment.due_date && 'Vence ' + displayDate(payment.due_date)].filter(Boolean).join(' · '),
        { class: 'guardian-meta' }),
      node('p', (states[String(payment.status || '').toLowerCase()] || payment.status || 'Sin estado') + ' · ' + currency.format(payment.amount ?? 0)),
      ...(payment.paid_amount != null && Number(payment.paid_amount) > 0
        ? [node('p', 'Pagado: ' + currency.format(payment.paid_amount) +
          (payment.paid_at ? ' · ' + displayDate(payment.paid_at) : ''))] : [])
    ]);
  }

  function renderReports(reports) {
    const labels = { income: 'Recaudado', expenses: 'Gastado', balance: 'Saldo', pending: 'Pendiente' };
    return contentSection('Informes publicados', 'informes', reports, report => [
      node('h3', report.title || 'Informe del curso'),
      node('p', [report.period, displayDate(report.published_at)].filter(Boolean).join(' · '), { class: 'guardian-meta' }),
      ...Object.entries(labels)
        .filter(([key]) => report[key] != null && Number.isFinite(Number(report[key])))
        .map(([key, label]) => node('p', label + ': ' + currency.format(report[key])))
    ]);
  }

  function renderNotifications(notifications, member) {
    const unread = notifications.filter(item => !item.read).length;
    return contentSection(unread ? 'Notificaciones (' + unread + ' nuevas)' : 'Notificaciones',
      'notificaciones', notifications, notification => {
        const link = node('a', notification.title || 'Novedad del curso', { href: '#' + notification.section });
        const items = [node('p', displayDate(notification.event_at), { class: 'guardian-meta' }), link];
        if (!notification.read) {
          items.push(button('Marcar como leída', async () => {
            await rpc('notification_read', { p_member: member, p_event: notification.event_id });
            if (selected === member) await studentsPage();
          }));
        }
        return items;
      });
  }

  async function overview(member, panel) {
    selected = member;
    const number = ++requestNumber;
    panel.replaceChildren();
    message('Cargando alumno…');
    try {
      const result = await rpc('student_overview', { p_member: member });
      if (number !== requestNumber) return;
      panel.replaceChildren(
        renderPayments(result.payments),
        renderReports(result.reports),
        contentSection('Avisos del curso', 'avisos', result.notices, notice => [
          node('h3', notice.title || 'Aviso'),
          node('p', displayDate(notice.published_at), { class: 'guardian-meta' }),
          node('p', notice.message)
        ]),
        renderNotifications(result.notifications, member)
      );
      message('');
    } catch (error) {
      if (number === requestNumber) errorMessage(error);
    }
  }

  async function studentsPage() {
    title('Mis alumnos');
    const number = ++requestNumber;
    const students = await rpc('student_list');
    if (number !== requestNumber) return;
    if (!students.length) {
      main.replaceChildren(node('p', 'No tienes alumnos con acceso activo.'), button('Actualizar alumnos', studentsPage));
      return;
    }
    const panel = node('div');
    const [selector, select] = studentSelector(students, selected, id => overview(id, panel));
    const actions = node('div', null, { class: 'guardian-actions' });
    actions.append(button('Actualizar alumnos', studentsPage),
      node('a', 'Entrar al panel habitual', { href: '/login.html' }));
    main.replaceChildren(selector, actions, panel);
    await overview(select.value, panel);
  }

  async function load() {
    const number = ++authRequestNumber;
    message('Cargando…');
    let currentUser;
    try {
      currentUser = await api.getCurrentUser();
    } catch (error) {
      if (number !== authRequestNumber) return;
      if (![401, 403].includes(error.status)) throw error;
    }
    if (number !== authRequestNumber) return;
    user = currentUser;
    message('');
    if (signout) signout.hidden = !user;
    if (!user) {
      if (managing) main.replaceChildren(node('a', 'Iniciar sesión', { href: '/login.html' }));
      else loginForm();
    } else if (managing) {
      await management();
    } else if (token) {
      acceptForm();
    } else {
      await studentsPage();
    }
  }

  signout?.addEventListener('click', () => busy(signout, async () => {
    const accessToken = await api.getAccessToken();
    try {
      await fetch(api.url + '/auth/v1/logout?scope=local', {
        method: 'POST', headers: { ...authHeaders, Authorization: 'Bearer ' + accessToken }
      });
    } finally {
      for (const key of [api.authSessionKey, api.sdkStorageKey, 'cursapp_session_v1', 'cursapp_active_role_v1',
        'cursapp_active_profile_v1', 'cursapp_active_course_v1', 'cursapp_active_miembro_id_v1']) {
        localStorage.removeItem(key);
      }
      main.replaceChildren();
      await load();
    }
  }));

  function revalidate() {
    main.replaceChildren();
    ++requestNumber;
    load().catch(errorMessage);
  }

  window.addEventListener('pageshow', event => {
    if (event.persisted) revalidate();
  });

  window.addEventListener('storage', event => {
    if (event.key === api.authSessionKey || event.key === api.sdkStorageKey) revalidate();
  });

  window.addEventListener('hashchange', () => {
    if (takeInvitation()) revalidate();
  });

  takeInvitation();
  load().catch(errorMessage);
})();
