/* Shared, display-only course context. Membership IDs and stored names are never changed. */
(function (root) {
  'use strict';
  const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
  const lower = value => value.toLocaleLowerCase('es-CL');
  const particles = new Set(['de','del','la','las','los','y','e','da','dos','van','von']);
  function titleCase(value, school = false) {
    return clean(value).split(' ').map((word, i) => {
      if (!word) return '';
      const lo = lower(word);
      if (i && particles.has(lo)) return lo;
      // Preserve intentional mixed case and short uppercase school acronyms.
      if (word !== lo && word !== word.toLocaleUpperCase('es-CL')) return word;
      if (school && /^[A-ZÁÉÍÓÚÑ]{2,3}$/.test(word)) return word;
      return lo.replace(/(^|[-'’])\p{L}/gu, letter => letter.toLocaleUpperCase('es-CL'));
    }).join(' ');
  }
  function personName(value) { return titleCase(value); }
  function studentName(student) {
    // Only reverse an explicit "surname, given name" notation. Never guess from two words.
    const raw = clean(typeof student === 'string' ? student : student?.student_name);
    const parts = raw.split(',').map(clean);
    return personName(parts.length === 2 && parts.every(Boolean) ? parts.reverse().join(' ') : raw);
  }
  function schoolName(value) { return titleCase(value, true); }
  function courseName(student = {}) {
    const level = clean(student.level), letter = clean(student.letter).toLocaleUpperCase('es-CL');
    const year = clean(student.school_year ?? student.year);
    const fallback = clean(student.course_name ?? student.name)
      .replace(/^Colegio\s*[·•|]\s*/i, '');
    if (level) return [level + letter, year].filter(Boolean).join(' ');
    if (fallback) return [fallback, year && !fallback.includes(year) ? year : ''].filter(Boolean).join(' ');
    return year || '';
  }
  const icons = {
    student: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    school: '<path d="m2 10 10-5 10 5-10 5-10-5Z"/><path d="M6 12v5c4 3 8 3 12 0v-5M22 10v6"/>',
    course: '<path d="M6 3h9l3 3v15H6zM14 3v4h4M9 11h6M9 15h6"/>'
  };
  function column(key, label, value) {
    return '<div class="mxRoleContextItem"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
      icons[key] + '</svg><span>' + label + '</span><strong data-mx-context-' + key + '>' + esc(value || '—') + '</strong></div>';
  }
  const guardianChangeLink = '<a class="mxRoleContextChange" href="/alumnos.html?elegir=1">Cambiar alumno <span aria-hidden="true">⌄</span></a>';
  function card(context = {}) {
    const directivaAttrs = context.directiva ? ' data-mx-directiva="1" data-course-key="' + esc(context.courseKey) +
      '" data-course-id="' + esc(context.courseId) + '"' : '';
    const action = context.change ? guardianChangeLink : '';
    const guardianAttrs = context.guardian ? ' data-mx-guardian="1"' : '';
    return '<section class="mxRoleContextCard" aria-label="Datos del alumno y curso"' + directivaAttrs + guardianAttrs + '>' +
      '<div class="mxRoleContextGrid">' + column('student','Alumno/a',context.student) +
      column('school','Colegio',context.school) + column('course','Curso',context.course) +
      '</div>' + action + '</section>';
  }
  function guardianCard(active, fallback = {}) {
    return card({
      student: studentName(active || fallback.student),
      school: schoolName(active?.school_name || fallback.school),
      course: active ? courseName(active) || fallback.course : fallback.course,
      guardian: true,
      change: active?.canSwitchStudent === true
    });
  }
  function refreshGuardianChange(active) {
    root.document.querySelectorAll('.mxRoleContextCard[data-mx-guardian]').forEach(el => {
      const link = el.querySelector('.mxRoleContextChange');
      if (active?.canSwitchStudent === true) {
        if (!link) el.insertAdjacentHTML('beforeend', guardianChangeLink);
      } else if (link) link.remove();
    });
  }
  function ownStudents(students, courseKey, courseId) {
    if (!Array.isArray(students)) return [];
    const id = clean(courseId), key = clean(courseKey);
    return students.filter(student => key
      ? clean(student.course_key) === key
      : id && clean(student.course_id) === id);
  }
  function ownStudentLabel(students, courseKey, courseId) {
    if (students === null) return 'Consultando…';
    if (!Array.isArray(students)) return 'No disponible';
    const matches = ownStudents(students, courseKey, courseId);
    if (!matches.length) return 'Sin alumno asociado';
    if (matches.length > 1) return matches.length + ' alumnos vinculados';
    return studentName(matches[0]);
  }
  let directivaStudents = null;
  let verifiedName = '';
  let generation = 0;
  function directivaCard(context = {}) {
    return card({
      directiva: true, courseKey: context.courseKey, courseId: context.courseId,
      student: ownStudentLabel(directivaStudents, context.courseKey, context.courseId),
      school: schoolName(context.school),
      course: context.course
    });
  }
  function directivaName(fallback) { return verifiedName || personName(fallback); }
  function refreshDisplayedContext() {
    root.document.querySelectorAll('.mxRoleContextCard[data-mx-directiva]').forEach(el => {
      const field = el.querySelector('[data-mx-context-student]');
      if (field) field.textContent = ownStudentLabel(directivaStudents, el.dataset.courseKey, el.dataset.courseId);
    });
    if (verifiedName) root.document.querySelectorAll('header .presBrandName, header .tesHeaderName').forEach(el => {
      el.textContent = verifiedName;
    });
  }
  async function refreshDirectiva() {
    const num = ++generation;
    const api = root.CURSAPP_SUPABASE;
    try {
      if (!api) throw new Error('Supabase no disponible');
      const user = await api.getCurrentUser();
      if (!user?.id) throw new Error('Sin sesión');
      const [students, accounts] = await Promise.all([
        api.request('rpc/mx_guardian_dashboard_students', { method: 'POST', cache: 'no-store', body: '{}' }).catch(() => undefined),
        api.request('usuarios?id=eq.' + encodeURIComponent(user.id) + '&select=id,nombre', { cache: 'no-store' }).catch(() => [])
      ]);
      if (num !== generation) return;
      directivaStudents = Array.isArray(students) ? students : undefined;
      const account = Array.isArray(accounts) ? accounts.find(row => row.id === user.id) : null;
      verifiedName = account?.nombre ? personName(account.nombre) : '';
    } catch (_) {
      if (num !== generation) return;
      directivaStudents = undefined;
      verifiedName = '';
    }
    refreshDisplayedContext();
  }
  const read = (key, fallback) => {
    try { return JSON.parse(root.localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
  };
  function currentDirectivaCard(courseKey) {
    const session = read('cursapp_session_v1',{});
    const key = clean(courseKey || session.courseKey);
    const catalog = read('cursapp_courses_v1',[]);
    const wrapper = read('cursapp_course_v1',{});
    const item = (Array.isArray(catalog) ? catalog.find(c => key && clean(c.courseKey || c.key) === key) : null) ||
      (key && clean(wrapper.courseKey) === key ? wrapper : {});
    const course = item.course || item;
    const same = Boolean(key && clean(session.courseKey) === key);
    return directivaCard({
      courseKey: key, courseId: course.curso_id || course.course_id || course.id,
      school: course.schoolName || course.colegio || course.school || (same ? session.schoolName || session.colegio || session.school : ''),
      course: courseName({ level: course.level || course.nivel, letter: course.letter || course.letra,
        year: course.year || course.anio, name: course.courseLabel || course.nombre || course.name || (same ? session.courseLabel || session.curso : '') })
    });
  }
  const api = Object.freeze({personName, studentName, schoolName, courseName, guardianCard, refreshGuardianChange, directivaCard, directivaName, currentDirectivaCard, ownStudentLabel});
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MX_ROLE_CONTEXT_CARD = api;
  if (root.document && /\/(?:presidente|tesorero)(?:\.html)?\/?$/.test(root.location.pathname)) {
    root.document.addEventListener('DOMContentLoaded', refreshDirectiva, {once: true});
    root.addEventListener('pageshow', event => { if (event.persisted) refreshDirectiva(); });
    root.document.addEventListener('visibilitychange', () => {
      if (!root.document.hidden) refreshDirectiva();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
