(function () {
  'use strict';

  const api = window.CURSAPP_SUPABASE;
  const main = document.querySelector('#guardian-main');
  const status = document.querySelector('#guardian-status');
  const heading = document.querySelector('#guardian-title');
  const signout = document.querySelector('#guardian-signout');
  const managing = document.body.dataset.guardianPage === 'manage';
  const authHeaders = { apikey: api.publishableKey, 'Content-Type': 'application/json' };
  const invitation = window.MX_INVITATION_AUTH;
  let token = !managing && new URLSearchParams(location.search).get('invitacion') === '1' ? invitation.read() : null;
  let user;
  let register = false;
  let requestNumber = 0;
  let authRequestNumber = 0;

  function takeInvitation() {
    if (managing) return false;
    const incoming = new URLSearchParams(location.hash.slice(1)).get('invitacion');
    if (!invitation.save(incoming)) return false;
    token = incoming;
    register = false;
    history.replaceState(null, '', invitation.resume);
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
    status.hidden = !text;
    status.classList.toggle('guardian-error', error);
    status.classList.toggle('guardian-loading', !error && text === 'Cargando…');
  }

  function beginLoading() {
    if (heading) {
      heading.hidden = true;
      document.title = 'Cargando… · MiCursoX';
    }
    if (signout) signout.hidden = true;
    main.replaceChildren();
    main.setAttribute('aria-busy', 'true');
    message('Cargando…');
  }

  function completeLoading(error = false) {
    main.setAttribute('aria-busy', 'false');
    if (signout) signout.hidden = !user;
    if (!error) message('');
  }

  function errorMessage(error) {
    completeLoading(true);
    const trusted = ['22023', '23505', '42501'].includes(error.data?.code);
    message(trusted ? error.message : 'No pudimos completar la solicitud. Intenta nuevamente.', true);
  }

  function button(text, action, className = 'btn ghost') {
    const el = node('button', text, { type: 'button', class: className });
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

  const display = window.MX_ROLE_CONTEXT_CARD;
  const studentName = student => display?.studentName(student) || student.student_name || 'Alumno';
  const courseParts = student => [...new Set([display?.schoolName(student.school_name) || student.school_name,
    display?.courseName(student) || student.course_name].filter(Boolean))];
  const personName = name => display?.personName(name) || name;
  function studentLabel(student) {
    return [studentName(student), ...courseParts(student)].join(' · ');
  }

  function title(text) {
    if (heading) {
      heading.textContent = text;
      heading.hidden = false;
    }
    document.title = text + ' · MiCursoX';
  }

  const invitationForm = !managing && window.MX_GUARDIAN_INVITATION_FORM({ node, button, field });

  async function welcome(number) {
    const current = token;
    const data = await invitation.preview(current);
    if (number !== authRequestNumber || current !== token) return;
    title('Invitación de apoderado');
    if (!data) {
      main.replaceChildren(node('p', 'Esta invitación ya no está disponible. Solicita una nueva a la directiva.',
        { class: 'card' }));
      completeLoading();
      return;
    }
    const options = {
      user, register, change: signOut, resume: load,
      showRegistration() {
        register = true;
        invitationForm.render(main, data, { ...options, register });
      },
      async accept(profile) {
        const member = profile ? await rpc('onboard_accept', {
          p_token: current, p_name: profile.name, p_phone: profile.phone, p_terms: profile.terms,
          p_privacy: profile.privacy, p_browser: navigator.userAgent.slice(0, 500)
        }) : await rpc('accept', { p_token: current });
        if (current !== token) return;
        invitation.clear(current);
        token = null;
        history.replaceState(null, '', location.pathname);
        beginLoading();
        window.MX_GUARDIAN_CONTEXT.open(member);
      }
    };
    invitationForm.render(main, data, options);
    completeLoading();
  }

  function invitationState(student, kind, body) {
    if (student.invitation_kind !== kind) return false;
    if (student.invitation_state === 'pending') {
      body.append(node('p', 'Invitación pendiente · ' + student.invited_email +
        ' · Vence el ' + displayDate(student.expires_at)),
        button('Cancelar invitación', async () => {
          await rpc('cancel', { p_member: student.member_id, p_invitation: student.invitation_id });
          await management(student.member_id);
          message('Invitación cancelada.');
        }));
      return true;
    }
    const statusLabel = student.invitation_state === 'expired' ? 'Invitación vencida' : 'Invitación cancelada';
    body.append(node('p', statusLabel, { class: 'guardian-meta' }));
    return false;
  }

  function inviteForm(student, kind, label) {
    const form = node('form', null, { class: 'guardian-form' });
    const [emailLabel, email] = field('Correo del ' + label, { type: 'email', required: '', maxlength: '254' });
    const submit = node('button', 'Invitar ' + label, {
      type: 'submit', class: kind === 'primary' ? 'btn guardian-primary' : 'btn ghost'
    });
    form.append(emailLabel, submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      busy(submit, async () => {
        const recipient = email.value.trim();
        const { error } = await api.functions.invoke('guardian-invitation', {
          body: { member_id: student.member_id, email: recipient, kind }
        });
        if (error) throw error;
        await management(student.member_id);
        message('Invitación enviada a ' + recipient + '.');
      });
    });
    return form;
  }

  function manageStudent(student, panel) {
    const primary = node('section', null, { class: 'card guardian-form', 'aria-labelledby': 'guardian-primary-title' });
    const secondary = node('section', null, { class: 'card guardian-form', 'aria-labelledby': 'guardian-secondary-title' });
    const primaryStates = {
      associated: 'Cuenta asociada y aprobada',
      unapproved: 'Cuenta asociada, pendiente de aprobación o inactiva',
      unassociated: 'Sin cuenta asociada',
      unavailable: 'Alumno no habilitado'
    };
    primary.append(node('h2', 'Apoderado principal', { id: 'guardian-primary-title' }),
      node('p', primaryStates[student.primary_state]));
    if (student.primary_name) primary.append(node('strong', personName(student.primary_name)));
    if (student.primary_email) primary.append(node('p', student.primary_email, { class: 'guardian-meta' }));
    if (student.primary_state !== 'associated' && !invitationState(student, 'primary', primary) && student.can_invite_primary) {
      primary.append(inviteForm(student, 'primary', 'apoderado principal'));
    }

    secondary.append(node('h2', 'Segundo apoderado', { id: 'guardian-secondary-title' }));
    if (student.link_id) {
      secondary.append(node('p', 'Vínculo activo'));
      if (student.linked_name || student.linked_email) secondary.append(node('strong', student.linked_name ? personName(student.linked_name) : student.linked_email));
      if (student.linked_name && student.linked_email) secondary.append(node('p', student.linked_email, { class: 'guardian-meta' }));
      secondary.append(button('Revocar vínculo', async () => {
        if (!window.confirm('¿Revocar el acceso del segundo apoderado de este alumno?')) return;
        await rpc('revoke', { p_member: student.member_id, p_link: student.link_id });
        await management(student.member_id);
        message('Vínculo revocado.');
      }));
    } else if (!invitationState(student, 'secondary', secondary)) {
      if (student.can_invite) {
        secondary.append(node('p', 'Sin vínculo activo'), inviteForm(student, 'secondary', 'segundo apoderado'));
      } else {
        secondary.append(node('p', 'Disponible cuando la cuenta del apoderado principal esté asociada y aprobada.'),
          node('button', 'Invitar segundo apoderado', { type: 'button', class: 'btn ghost', disabled: '' }));
      }
    }
    panel.replaceChildren(primary, secondary);
  }

  function studentSelector(students, initial, action) {
    const [wrapper, select] = field('Alumno, colegio y curso', { 'aria-describedby': 'guardian-selection' }, 'select');
    const details = node('div', null, { id: 'guardian-selection', class: 'guardian-selection', 'aria-live': 'polite' });
    const container = node('div', null, { class: 'guardian-picker' });
    container.append(wrapper, details);
    for (const student of students) {
      select.append(node('option', studentLabel(student), { value: student.member_id }));
    }
    if (students.some(student => student.member_id === initial)) select.value = initial;
    function showSelection() {
      const student = students.find(item => item.member_id === select.value);
      details.replaceChildren(node('strong', studentName(student)),
        ...courseParts(student).map(text => node('span', text)));
      return student;
    }
    showSelection();
    select.addEventListener('change', () => action(showSelection()));
    return [container, select];
  }

  async function management(initial) {
    const students = await rpc('manage_details');
    const panel = node('div', null, { class: 'guardian-roles' });
    if (!students.length) {
      main.replaceChildren(node('p', 'No hay alumnos disponibles para administrar en tus cursos.'));
      return;
    }
    const [selector, select] = studentSelector(students, initial, student => manageStudent(student, panel));
    main.replaceChildren(selector, panel);
    manageStudent(students.find(student => student.member_id === select.value), panel);
  }

  async function studentsPage(authNumber) {
    const number = ++requestNumber;
    const students = await window.MX_GUARDIAN_CONTEXT.list();
    if (number !== requestNumber || authNumber !== authRequestNumber) return;
    if (students.length === 1 && !new URLSearchParams(location.search).has('elegir')) {
      // Keep the initial loading state until the dashboard navigation completes.
      window.MX_GUARDIAN_CONTEXT.open(students[0].member_id);
      return;
    }
    title('Mis alumnos');
    if (!students.length) {
      main.replaceChildren(node('p', 'Aún no tienes alumnos asociados.', { class: 'card' }));
      completeLoading();
      return;
    }
    const grid = node('div', null, { class: 'guardian-student-grid' });
    for (const student of students) {
      const card = node('article', null, { class: 'card guardian-student-card' });
      card.append(node('span', student.is_primary ? 'Apoderado principal' : 'Segundo apoderado',
        { class: 'guardian-student-role' }), node('h2', studentName(student)),
        node('p', courseParts(student).join(' · '), { class: 'muted' }),
        node('a', 'Abrir panel', { class: 'btn primary',
          href: '/apoderado.html?alumno=' + encodeURIComponent(student.member_id),
          'aria-label': 'Abrir panel de ' + studentName(student) }));
      grid.append(card);
    }
    main.replaceChildren(grid);
    completeLoading();
  }

  async function load() {
    const number = ++authRequestNumber;
    user = null;
    beginLoading();
    let currentUser;
    try {
      currentUser = await api.getCurrentUser();
    } catch (error) {
      if (number !== authRequestNumber) return;
      if (![401, 403].includes(error.status)) throw error;
    }
    if (number !== authRequestNumber) return;
    user = currentUser;
    try {
      if (token && !managing) {
        await welcome(number);
      } else if (!user) {
        if (managing) {
          main.replaceChildren(node('a', 'Iniciar sesión', { href: '/login.html' }));
          completeLoading();
        } else location.replace('/login.html?alumnos=1');
      } else if (managing) {
        await management(new URLSearchParams(location.search).get("member"));
        if (number === authRequestNumber) completeLoading();
      } else {
        await studentsPage(number);
      }
    } catch (error) {
      if (number === authRequestNumber) errorMessage(error);
    }
  }

  async function signOut() {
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
  }

  signout?.addEventListener('click', () => busy(signout, signOut));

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
