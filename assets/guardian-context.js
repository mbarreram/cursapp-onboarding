(function () {
  'use strict';
  const api = () => window.CURSAPP_SUPABASE;
  const sessionKey = 'cursapp_session_v1';
  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
  };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const route = '/apoderado.html';
  const dashboard = /\/apoderado(?:\.html)?\/?$/.test(location.pathname);
  const rpc = (name, args = {}) => api().request('rpc/mx_guardian_' + name, {
    method: 'POST', cache: 'no-store', body: JSON.stringify(args)
  });
  const list = () => rpc('dashboard_students');
  let active = null;
  let accessCheckGeneration = 0;
  // The RPC returns only the authenticated account's authorized active students.
  // A duplicate membership row is not an alternative student.
  const hasAlternativeStudent = (students, selected) => students.some(student =>
    student.member_id && student.course_key && student.member_id !== selected.member_id);

  async function initialize() {
    const previous = read(sessionKey, {});
    const id = new URLSearchParams(location.search).get('alumno') ||
      (previous.role === 'apoderado' ? previous.dashboardMember : null);
    if (!id) return null;
    const [students, user] = await Promise.all([list(), api().getCurrentUser()]);
    const student = students.find(item => item.member_id === id);
    if (!student || !student.course_key) throw new Error('El acceso al alumno ya no está disponible.');
    const [members, accountRows] = await Promise.all([
      api().request('miembros_curso?usuario_id=eq.' + encodeURIComponent(user.id) +
        '&estado=eq.aprobado&select=rol', { cache: 'no-store' }),
      api().request('usuarios?id=eq.' + encodeURIComponent(user.id) + '&select=id,nombre', {
        cache: 'no-store'
      }).catch(() => [])
    ]);
    const roles = [...new Set(['apoderado', ...members.map(row => row.rol)])];
    const courseKey = student.course_key;
    const profileId = 'sb_' + id;
    // Name is display-only. Authorization remains based on the verified user and membership.
    const account = Array.isArray(accountRows) ? accountRows.find(row => row.id === user.id) : null;
    const name = [account?.nombre, user.user_metadata?.full_name, user.user_metadata?.nombre,
      user.user_metadata?.name].map(value => typeof value === 'string' ? value.trim() : '')
      .find(value => value && !value.includes('@')) || 'Apoderado';
    const course = { courseKey, schoolName: student.school_name, level: student.level, letter: student.letter,
      year: student.school_year, name: student.course_name, curso_id: student.course_id };
    const apoderado = { email: user.email, name, alumno: student.student_name };
    const enrollment = { id, miembroId: id, profileId, courseKey, email: user.email,
      alumno: student.student_name, apoderadoName: name, status: 'approved', activationStatus: 'paid', fromSupabase: true };
    const profile = { profileId, id: profileId, userId: user.id, role: 'apoderado', courseKey, course, apoderado,
      status: 'aprobado', activation: { status: 'paid' }, fromSupabase: true,
      supabase: { usuario_id: user.id, miembro_id: id, curso_id: student.course_id } };

    // These keys supply the existing shell with display context. Each dashboard load
    // and every restricted data request is independently checked at Supabase.
    write('cursapp_alumno_activo_v1', enrollment);
    write('cursapp_course_v1', { courseKey, course });
    localStorage.setItem('cursapp_active_miembro_id_v1', id);
    localStorage.setItem('cursapp_active_profile_v1', profileId);
    localStorage.setItem('cursapp_active_course_v1', courseKey);
    localStorage.setItem('cursapp_active_role_v1', 'apoderado');
    write(sessionKey, { userId: user.id, email: user.email, name, roles, role: 'apoderado', currentRole: 'apoderado',
      activeRole: 'apoderado', courseKey, profileId, activeProfile: profileId, activeMiembro: id,
      alumnoActivo: enrollment, dashboardMember: id });
    active = { ...student, user, roles, profile, canSwitchStudent: hasAlternativeStudent(students, student) };
    document.body.classList.add('guardian-context-dashboard');
    document.body.classList.toggle('guardian-linked-dashboard', !student.is_primary);
    const marketTarget = window.MX_MARKET_RETURN?.consume();
    if (marketTarget) location.replace(marketTarget);
    return active;
  }

  function leaveDashboard() {
    document.querySelector('#app')?.replaceChildren();
    location.replace('/alumnos.html?elegir=1');
    return false;
  }

  async function checkAccess() {
    if (!active) return;
    const generation = ++accessCheckGeneration;
    try {
      const students = await list();
      if (generation !== accessCheckGeneration) return;
      if (!students.some(student => student.member_id === active.member_id && student.is_primary === active.is_primary)) {
        leaveDashboard();
        return;
      }
      const canSwitchStudent = hasAlternativeStudent(students, active);
      const changed = active.canSwitchStudent !== canSwitchStudent;
      active.canSwitchStudent = canSwitchStudent;
      window.MX_ROLE_CONTEXT_CARD?.refreshGuardianChange?.(active);
      if (changed) window.dispatchEvent(new Event('cursapp:guardian-students-changed'));
    } catch (error) {
      if (generation !== accessCheckGeneration) return;
      if (error.status === 401 || error.status === 403) leaveDashboard();
    }
  }

  if (dashboard) {
    addEventListener('pageshow', event => { if (event.persisted) checkAccess(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkAccess(); });
  }

  const configured = api() ? Promise.resolve() : new Promise(resolve =>
    document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  const ready = dashboard ? configured.then(initialize).catch(leaveDashboard) : Promise.resolve(null);
  window.MX_GUARDIAN_CONTEXT = Object.freeze({
    ready, list, active: () => active,
    open: id => location.assign(route + '?alumno=' + encodeURIComponent(id)),
    payments: async id => {
      try { return await rpc('dashboard_payments', { p_member: id }); }
      catch (error) {
        if (error.status === 401 || error.status === 403) leaveDashboard();
        throw error;
      }
    },
    overview: id => rpc('student_overview', { p_member: id }),
    readEvent: (id, event) => rpc('notification_read', { p_member: id, p_event: event })
  });
})();
