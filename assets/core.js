/* ===========================
   Cursapp · core.js (Reset)
   - resetAll(): borra llaves de Cursapp + legacy
   - hardReset(): BORRA TODO localStorage del sitio (DEV) => no más datos fantasma
   - Expone window.CURSAPP.resetAll() y window.CURSAPP.hardReset()
   =========================== */

(function () {
  const LEGACY_KEYS = new Set(["campanas", "cobros", "pagos", "usuarios", "dashboardData"]);

  function goLogin() {
    location.assign("/index.html");
  }

  // ------------------------------------------------------------
  // Cross-page navigation helper (Perfil -> dashboards)
  // Guardamos un "siguiente tab" por unos segundos para que la
  // página destino abra la sección correcta.
  const NAV_TAB_KEY = "cursapp_nav_tab_v1";
  const NAV_AT_KEY = "cursapp_nav_at_v1";
  const NAV_TTL_MS = 15000;

  function setNextNavTab(tab) {
    try {
      if (!tab) return;
      localStorage.setItem(NAV_TAB_KEY, String(tab));
      localStorage.setItem(NAV_AT_KEY, String(Date.now()));
    } catch (e) {}
  }

  function consumeNextNavTab() {
    try {
      const tab = localStorage.getItem(NAV_TAB_KEY);
      const at = Number(localStorage.getItem(NAV_AT_KEY) || 0);
      // one-shot
      localStorage.removeItem(NAV_TAB_KEY);
      localStorage.removeItem(NAV_AT_KEY);
      if (!tab) return null;
      if (!at || Date.now() - at > NAV_TTL_MS) return null;
      return String(tab);
    } catch (e) {
      return null;
    }
  }

  function resetAll() {
    if (!confirm("⚠️ Reset demo: eliminará los datos de Cursapp en este navegador. ¿Continuar?")) return;

    const toDelete = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith("cursapp") || LEGACY_KEYS.has(k)) toDelete.push(k);
    }

    toDelete.forEach((k) => localStorage.removeItem(k));

    alert("✅ Demo reseteada. Volviendo al login.");
    goLogin();
  }

  // ✅ Reset TOTAL DEV: borra TODO el storage del sitio (la forma más robusta)
  function hardReset() {
    if (!confirm("🧨 Reset TOTAL (DEV): borrará TODO el almacenamiento local de este sitio. ¿Continuar?")) return;

    localStorage.clear();

    alert("✅ Reset TOTAL aplicado. Volviendo al login.");
    goLogin();
  }

  window.CURSAPP = window.CURSAPP || {};
  window.CURSAPP.resetAll = resetAll;
  window.CURSAPP.hardReset = hardReset;
  window.CURSAPP.goLogin = goLogin;
  window.CURSAPP.setNextNavTab = setNextNavTab;
  window.CURSAPP.consumeNextNavTab = consumeNextNavTab;

  function wire() {
    // si existe botón Reset demo
    const resetBtn = document.getElementById("resetMenuItem");
    if (resetBtn) resetBtn.onclick = resetAll;

    // si existe botón Reset total (dev)
    const hardBtn = document.getElementById("hardResetMenuItem");
    if (hardBtn) hardBtn.onclick = hardReset;

    // volver al login (onboarding)
    const backLogin = document.getElementById("backLogin");
    if (backLogin) backLogin.onclick = goLogin;

    // Atajo opcional: Ctrl/Cmd + Shift + R → hard reset
    document.addEventListener("keydown", (e) => {
      const isCmd = e.metaKey && e.shiftKey && (e.key === "R" || e.key === "r");
      const isCtrl = e.ctrlKey && e.shiftKey && (e.key === "R" || e.key === "r");
      if (isCmd || isCtrl) {
        e.preventDefault();
        hardReset();
      }
    });
  }

  document.addEventListener("DOMContentLoaded", wire);
})();


/* ============================================================
   Cursapp · core patches (v10.1)
   Parche mínimo:
   1) Al aprobar apoderados, asegurar pagos pendientes para campañas obligatorias ya creadas.
   2) Al marcar "No participo" (campañas NO obligatorias), forzar recálculo inmediato del pendiente
      ajustando amountRemaining (sin tocar pantallas específicas).
   ============================================================ */

(function(){
  // ---- helper: evento unificado ----
  function emitChanged(key){
    try{ window.dispatchEvent(new CustomEvent('cursapp:dataChanged', { detail:{ key:String(key||'') } })); }catch(e){}
  }

  // ---- patch localStorage.setItem una sola vez (si alguna pantalla no lo hizo) ----
  (function patchLocalStorageSetItem(){
    try{
      if(window.__cursapp_setItemPatched_core) return;
      const _orig = localStorage.setItem.bind(localStorage);
      localStorage.setItem = function(k, v){
        _orig(k, v);
        emitChanged(k);
      };
      window.__cursapp_setItemPatched_core = true;
    }catch(e){}
  })();

  // ---- scoped keys (por curso) ----
  function sk(base){
    try{
      if(window.CURSAPP && typeof window.CURSAPP.scopedKey === 'function') return window.CURSAPP.scopedKey(base);
    }catch(e){}
    return `cursapp_${base}`;
  }
  const KEY_TASKS = sk('tasks_v1');
  const KEY_PAYMENTS = sk('payments_v1');
  const KEY_ENROLLMENTS = sk('enrollments_v1');
  const KEY_OPTOUT = sk('optout_v1');

  function load(k, def){
    try{ return JSON.parse(localStorage.getItem(k) || JSON.stringify(def)); }catch(e){ return def; }
  }
  function save(k, v){
    try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){}
  }

  function uid(prefix){
    return `${prefix||'id'}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
  }

  function getSessionEmail(){
    try{
      const s = (window.CURSAPP && typeof window.CURSAPP.getSessionSafe === 'function')
        ? window.CURSAPP.getSessionSafe()
        : ((window.CURSAPP && typeof window.CURSAPP.getSession === 'function') ? window.CURSAPP.getSession() : null);
      const mail = (s && (s.email || s.userEmail || s.username)) || '';
      return String(mail||'').toLowerCase().trim();
    }catch(e){
      return '';
    }
  }

  // ------------------------------------------------------------
  // 1) Sync pagos al aprobar apoderados (campañas obligatorias)
  // ------------------------------------------------------------
  function enrollmentEmail(enr){
    return String(enr?.email || enr?.apoderadoEmail || enr?.userEmail || enr?.username || '').toLowerCase().trim();
  }

  function ensureMandatoryPaymentsForApproved(){
    // Fase 2A: desactivado. Los pagos pendientes se generan en Supabase (tabla pagos), no en localStorage.
    return false;
    
    const tasks = load(KEY_TASKS, []);
    const enrollments = load(KEY_ENROLLMENTS, []);
    const approved = (enrollments||[]).filter(e => String(e?.status||'').toLowerCase() === 'approved');
    if(!approved.length || !tasks.length) return false;

    const emails = approved.map(enrollmentEmail).filter(Boolean);
    if(!emails.length) return false;

    let payments = load(KEY_PAYMENTS, []);
    let changed = false;

    const mandatoryTasks = (tasks||[]).filter(t => !!t && (t.mandatoryParticipation === true));
    if(!mandatoryTasks.length) return false;

    for(const t of mandatoryTasks){
      const taskId = String(t.id||'');
      if(!taskId) continue;

      for(const email of emails){
        const exists = payments.some(p =>
          String(p?.fromTaskId||'') === taskId &&
          String(p?.apoderadoEmail||p?.email||'').toLowerCase().trim() === email
        );
        if(exists) continue;

        const type = String(t.type||'single');
        const months = Math.max(1, Number(t.months||1));
        payments.unshift({
          id: uid('p'),
          fromTaskId: taskId,
          concept: (type === 'monthly') ? `${String(t.title||'Campaña')} · Cuota 1/${months}` : 'Pago único',
          amount: Number(t.amount||0),
          amountRemaining: Number(t.amount||0),
          status: 'pending',
          dueDate: t.dueDate || '',
          createdAt: new Date().toISOString(),
          apoderadoEmail: email
        });
        changed = true;
      }
    }

    if(changed){
      save(KEY_PAYMENTS, payments);
      emitChanged(KEY_PAYMENTS);
    }
    return changed;
  }

  // ------------------------------------------------------------
  // 2) Opt-out: forzar recálculo inmediato de pendiente
  // ------------------------------------------------------------
  function normalizeOptOutMap(){
    const raw = load(KEY_OPTOUT, null);
    if(Array.isArray(raw)) return raw.map(String);
    if(raw && typeof raw === 'object'){
      const keys = Object.keys(raw);
      for(const k of keys){
        if(Array.isArray(raw[k])) return raw[k].map(String);
      }
    }
    return [];
  }

  function applyOptOutToPayments(){
    const optedTaskIds = new Set(normalizeOptOutMap().map(String));
    const me = getSessionEmail();
    if(!me) return false;

    const tasks = load(KEY_TASKS, []);
    const voluntary = new Set((tasks||[])
      .filter(t => t && t.mandatoryParticipation === false)
      .map(t => String(t.id||''))
      .filter(Boolean));

    let payments = load(KEY_PAYMENTS, []);
    let changed = false;

    payments = (payments||[]).map(p => {
      if(!p) return p;
      const email = String(p.apoderadoEmail || p.email || '').toLowerCase().trim();
      if(email && email !== me) return p;

      const tid = String(p.fromTaskId || p.taskId || p.campaignId || '');
      if(!tid || !voluntary.has(tid)) return p;

      const st = String(p.status||'').toLowerCase();
      if(st === 'paid' || st === 'credit') return p;

      const isOpted = optedTaskIds.has(tid);
      const curRem = Number(p.amountRemaining ?? p.amount ?? 0);

      if(isOpted){
        if(curRem !== 0 || !p.__optedOutCore){
          changed = true;
          return {
            ...p,
            __optedOutCore: true,
            __optedOutPrev: (p.__optedOutPrev != null) ? p.__optedOutPrev : curRem,
            amountRemaining: 0
          };
        }
        return p;
      }

      if(p.__optedOutCore){
        const prev = Number(p.__optedOutPrev ?? p.amount ?? 0);
        if(curRem !== prev){
          changed = true;
          const cp = { ...p, amountRemaining: prev };
          delete cp.__optedOutCore;
          delete cp.__optedOutPrev;
          return cp;
        }
      }
      return p;
    });

    if(changed){
      save(KEY_PAYMENTS, payments);
      emitChanged(KEY_PAYMENTS);
    }
    return changed;
  }

  // ---- listeners: reaccionar a cambios relevantes ----
  let __syncTimer = null;
  function scheduleSync(){
    try{ if(__syncTimer) clearTimeout(__syncTimer); }catch(e){}
    __syncTimer = setTimeout(()=>{
      try{ ensureMandatoryPaymentsForApproved(); }catch(e){}
      try{ applyOptOutToPayments(); }catch(e){}
    }, 80);
  }

  window.addEventListener('cursapp:dataChanged', (ev)=>{
    const k = String(ev?.detail?.key || '');
    if(!k) return;
    if(k === KEY_ENROLLMENTS || k === KEY_TASKS || k === KEY_OPTOUT) scheduleSync();
  });

  // Primer sync al cargar página (por si vienes de aprobar / cambiar optout)
  try{ scheduleSync(); }catch(e){}
})();

/* ============================================================
   Cursapp · Supabase Hybrid Bridge Fase 1A FIX v1
   - Autoritativo SOLO en assets/core.js.
   - No reemplaza localStorage.
   - Replica: colegios, cursos, usuarios, miembros_curso, campanas.
   - Evita upsert para no exigir políticas UPDATE en esta fase dev.
   - Deja diagnóstico en localStorage sin alertas visibles.
   - Fase 1C: hidrata campañas desde Supabase hacia caché local por curso.
   ============================================================ */
(function(){
  if (window.__CURSAPP_SUPABASE_HYBRID_FASE1A_CORE_FIX__) return;
  window.__CURSAPP_SUPABASE_HYBRID_FASE1A_CORE_FIX__ = true;

  const SB_CONFIG = window.CURSAPP_SUPABASE || {};
  const SB_URL = SB_CONFIG.url;
  const SB_KEY = SB_CONFIG.publishableKey;
  const MAP_KEY = "cursapp_supabase_ids_v1";
  const LOG_KEY = "cursapp_supabase_last_sync_v1";
  const ALERT_KEY = "cursapp_supabase_alert_once_v1";

  window.CURSAPP = window.CURSAPP || {};

  // Scope por curso. Si no hay curso activo, usa global.
  if (typeof window.CURSAPP.scopedKey !== "function") {
    window.CURSAPP.scopedKey = function(base){
      const verifiedCourse = window.MX_GUARDIAN_CONTEXT?.active()?.course_key;
      if(verifiedCourse) return "cursapp_" + verifiedCourse + "_" + base;
      let courseKey = "global";
      try { courseKey = String(localStorage.getItem("cursapp_active_course_v1") || "global").trim() || "global"; } catch(e) {}
      return "cursapp_" + courseKey + "_" + base;
    };
  }

  function log(status, detail){
    try{
      const row = { status, detail: detail || {}, at: new Date().toISOString(), version: "fase1c2-campanas-supabase-authoritative" };
      localStorage.setItem(LOG_KEY, JSON.stringify(row));
      window.CURSAPP_SUPABASE_STATUS = row;
      if (status === "error") console.warn("Cursapp Supabase sync", row);
      else console.log("Cursapp Supabase sync", row);
      // Sin alertas en producción. El diagnóstico queda en localStorage y console.
    }catch(e){}
  }

  function maybeAlert(row){
    // Alertas temporales desactivadas: el estado queda en localStorage y consola.
    // Usar: JSON.parse(localStorage.getItem("cursapp_supabase_last_sync_v1"))
    return;
  }

  function parseJSON(v, fallback){ try{ if(v == null || v === "") return fallback; return JSON.parse(v); }catch(e){ return fallback; } }
  function loadJSON(k, fallback){ try{ return parseJSON(localStorage.getItem(k), fallback); }catch(e){ return fallback; } }
  function saveJSON(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function q(v){ return encodeURIComponent(String(v == null ? "" : v)); }
  function asInt(v){ const n = parseInt(v,10); return Number.isFinite(n) ? n : null; }
  function cleanDate(v){ const s = String(v || "").slice(0,10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }

  function activeCourseKey(){
    try{
      const s = loadJSON("cursapp_session_v1", null) || {};
      return String(localStorage.getItem("cursapp_active_course_v1") || s.courseKey || "").trim();
    }catch(e){ return ""; }
  }

  function taskFromSupabase(row){
    row = row || {};
    const id = row.local_id || row.campaign_id || row.id || ("sb_campaign_" + Date.now());
    const type = String(row.tipo || "single");
    const status = String(row.estado || "activa").toLowerCase();
    return {
      id: String(id),
      supabaseId: row.id || "",
      title: row.titulo || row.nombre || "Campaña",
      type: type,
      amount: Number(row.monto || 0) || 0,
      goalTotal: Number(row.goal_total || row.meta || 0) || 0,
      goal_total: Number(row.goal_total || row.meta || 0) || 0,
      meta: Number(row.meta || row.goal_total || 0) || 0,
      startDate: row.fecha_inicio || "",
      dueDate: row.fecha_vencimiento || "",
      endDate: row.fecha_vencimiento || "",
      months: Number(row.meses || 1) || 1,
      mandatoryParticipation: row.obligatoria !== false,
      status: status,
      closed: status === "cerrada" || status === "closed",
      fromSupabase: true,
      updatedAt: row.updated_at || row.created_at || new Date().toISOString()
    };
  }

  function mergeTasksById(localTasks, remoteTasks){
    // Fase 1C.2: Supabase es fuente oficial de campañas.
    // No mezclar campañas antiguas de localStorage porque duplica o muestra campañas fantasmas.
    const out = [];
    const seen = new Set();
    function keyOf(t){
      return String(t?.supabaseId || t?.id || [t?.title,t?.amount,t?.startDate,t?.dueDate].join("|") || "");
    }
    (remoteTasks || []).forEach(t=>{
      const k = keyOf(t);
      if(!k || seen.has(k)) return;
      seen.add(k);
      out.push(t);
    });
    return out;
  }

  function mapLoad(){
    const m = loadJSON(MAP_KEY, {});
    m.cursos = m.cursos || {}; m.colegios = m.colegios || {}; m.usuarios = m.usuarios || {}; m.miembros = m.miembros || {}; m.campanas = m.campanas || {};
    return m;
  }
  function mapSave(m){ saveJSON(MAP_KEY, m); }

  async function sb(path, opts){
    if(window.CURSAPP_SUPABASE && typeof window.CURSAPP_SUPABASE.request === "function"){
      return window.CURSAPP_SUPABASE.request(path, opts);
    }
    const headers = Object.assign({
      "apikey": SB_KEY,
      "Authorization": "Bearer " + SB_KEY,
      "Content-Type": "application/json",
      "Prefer": "return=representation"
    }, (opts && opts.headers) || {});
    const res = await fetch(SB_URL + "/rest/v1/" + path, Object.assign({}, opts || {}, { headers }));
    const text = await res.text();
    let data = null;
    try{ data = text ? JSON.parse(text) : null; }catch(e){ data = text; }
    if(!res.ok){
      const msg = (data && (data.message || data.error || data.hint || data.details)) || text || ("HTTP " + res.status);
      throw new Error(msg);
    }
    return data;
  }
  async function selectOne(table, query){
    const data = await sb(table + "?" + query + "&limit=1", { method:"GET" });
    return Array.isArray(data) ? (data[0] || null) : null;
  }
  async function insert(table, body){
    const data = await sb(table, { method:"POST", body: JSON.stringify(body) });
    return Array.isArray(data) ? (data[0] || null) : data;
  }

  function normalizeCourseObj(obj){
    if(!obj) return null;
    const c = obj.course || obj;
    const courseKey = String(obj.courseKey || c.courseKey || "").trim();
    if(!courseKey) return null;
    return {
      courseKey,
      inviteCode: String(obj.inviteCode || c.inviteCode || ""),
      schoolName: String(c.schoolName || c.school || c.colegio || c.nombreColegio || "Colegio").trim() || "Colegio",
      regionName: String(c.regionName || c.region || "").trim(),
      comunaName: String(c.comunaName || c.comuna || "").trim(),
      schoolId: String(c.schoolId || c.colegioId || "").trim(),
      level: String(c.level || c.nivel || "").trim(),
      letter: String(c.letter || c.letra || "").trim(),
      year: asInt(c.year || c.anio || c.año),
      jornada: String(c.jornada || "").trim()
    };
  }

  function allLocalCourses(){
    const out = [];
    const current = loadJSON("cursapp_course_v1", null); if(current) out.push(current);
    const list = loadJSON("cursapp_courses_v1", []); if(Array.isArray(list)) list.forEach(x=>out.push(x));
    const profiles = loadJSON("cursapp_profiles_v1", []);
    if(Array.isArray(profiles)) profiles.forEach(p=>{ if(p && p.courseKey && p.course) out.push({ courseKey:p.courseKey, inviteCode:p.inviteCode || "", course:p.course }); });
    const seen = new Set();
    return out.filter(x=>{ const c = normalizeCourseObj(x); if(!c) return false; if(seen.has(c.courseKey)) return false; seen.add(c.courseKey); return true; });
  }

  async function ensureColegio(course){
    const m = mapLoad();
    const ck = [course.schoolName, course.regionName, course.comunaName].join("|");
    if(m.colegios[ck]) return m.colegios[ck];
    let row = await selectOne("colegios", "nombre=eq." + q(course.schoolName) + "&region=eq." + q(course.regionName) + "&comuna=eq." + q(course.comunaName) + "&select=id");
    if(!row){
      row = await insert("colegios", {
        nombre: course.schoolName,
        region: course.regionName || null,
        comuna: course.comunaName || null,
        rbd: course.schoolId || null,
        es_catalogo_demo: /\(demo\)/i.test(course.schoolName)
      });
    }
    if(row && row.id){ const mm = mapLoad(); mm.colegios[ck] = row.id; mapSave(mm); return row.id; }
    return null;
  }

  async function ensureCurso(courseLike){
    const course = normalizeCourseObj(courseLike);
    if(!course) return null;
    const mm0 = mapLoad();
    if(mm0.cursos[course.courseKey]) return mm0.cursos[course.courseKey];
    let existing = await selectOne("cursos", "course_key=eq." + q(course.courseKey) + "&select=id");
    if(existing && existing.id){ const mm = mapLoad(); mm.cursos[course.courseKey] = existing.id; mapSave(mm); return existing.id; }
    const colegioId = await ensureColegio(course);
    const nombreCurso = `${course.schoolName} · ${course.level}${course.letter} ${course.year || ""}`.replace(/\s+/g," ").trim();
    const row = await insert("cursos", {
      colegio_id: colegioId,
      nombre: nombreCurso || "Curso Cursapp",
      nivel: course.level || null,
      letra: course.letter || null,
      anio: course.year,
      jornada: course.jornada || null,
      course_key: course.courseKey,
      invite_code: course.inviteCode || null,
      estado: "activo"
    });
    if(row && row.id){ const mm = mapLoad(); mm.cursos[course.courseKey] = row.id; mapSave(mm); return row.id; }
    return null;
  }

  function findLocalUserById(userId){
    try{
      const id = String(userId || "").trim();
      if(!id) return null;
      const users = loadJSON("cursapp_users_v1", []);
      return (Array.isArray(users) ? users : []).find(u => String(u.userId || u.id || "").trim() === id) || null;
    }catch(e){ return null; }
  }

  function emailFromUserOrProfile(userLike, profileLike){
    const byDirect = String(userLike?.email || profileLike?.email || profileLike?.userEmail || profileLike?.apoderado?.email || "").toLowerCase().trim();
    if(byDirect) return byDirect;
    const local = findLocalUserById(profileLike?.userId || userLike?.userId || userLike?.id);
    return String(local?.email || "").toLowerCase().trim();
  }

  async function ensureUsuario(userLike, profileLike){
    const email = emailFromUserOrProfile(userLike, profileLike);
    if(!email) return null;
    const m = mapLoad(); if(m.usuarios[email]) return m.usuarios[email];
    let existing = await selectOne("usuarios", "email=eq." + q(email) + "&select=id");
    if(existing && existing.id){ const mm = mapLoad(); mm.usuarios[email] = existing.id; mapSave(mm); return existing.id; }
    const name = String(profileLike?.apoderado?.name || profileLike?.directiva?.name || profileLike?.name || userLike?.name || "").trim();
    const phone = String(profileLike?.apoderado?.phone || profileLike?.phone || "").trim();
    const row = await insert("usuarios", { email, nombre: name || null, telefono: phone || null, rol_global: "usuario", estado: "activo" });
    if(row && row.id){ const mm = mapLoad(); mm.usuarios[email] = row.id; mapSave(mm); return row.id; }
    return null;
  }

  async function upsertMiembro(profile){
    if(!profile || !profile.courseKey || !profile.role) return null;
    const cursoId = await ensureCurso({ courseKey:profile.courseKey, inviteCode:profile.inviteCode || "", course:profile.course || {} });
    if(!cursoId) return null;
    const email = emailFromUserOrProfile({}, profile);
    const userId = await ensureUsuario({ email, userId: profile.userId }, profile);
    const rol = String(profile.role || "apoderado").toLowerCase();
    const alumno = String(profile.apoderado?.alumno || profile.alumno || "").trim();
    const nombre = String(profile.apoderado?.name || profile.directiva?.name || profile.name || "").trim();
    const key = [cursoId, email || profile.userId || "sin-email", rol, alumno].join("|");
    const m = mapLoad(); if(m.miembros[key]) return m.miembros[key];
    let found = null;
    // Reutilizar al alumno exacto para no crear un miembro duplicado al sincronizar.
    // El correo puede compartirse entre hermanos; nunca buscar solo por email.
    if(rol === "apoderado" && alumno){
      const candidates = await sb("miembros_curso?curso_id=eq." + q(cursoId) + "&rol=eq.apoderado&select=id,nombre_alumno,email,usuario_id&order=created_at.asc");
      found = (Array.isArray(candidates) ? candidates : []).find(x => String(x.nombre_alumno||"").toLocaleLowerCase("es-CL").trim() === alumno.toLocaleLowerCase("es-CL").trim() && ((userId && String(x.usuario_id||"") === String(userId)) || (email && String(x.email||"").toLowerCase().trim() === String(email).toLowerCase().trim()))) || null;
    }else if(email){
      found = await selectOne("miembros_curso", "curso_id=eq." + q(cursoId) + "&email=eq." + q(email) + "&rol=eq." + q(rol) + "&select=id");
    }
    if(found && found.id){ const mm = mapLoad(); mm.miembros[key] = found.id; mapSave(mm); return found.id; }
    const row = await insert("miembros_curso", {
      curso_id: cursoId,
      usuario_id: userId,
      rol,
      nombre_apoderado: nombre || null,
      nombre_alumno: alumno || null,
      email: email || null,
      estado: String(profile.status || (rol === "apoderado" ? "pendiente" : "aprobado")).toLowerCase(),
      activacion_pagada: (rol === "presidente" || rol === "tesorero") ? true : (String(profile.activation?.status || "").toLowerCase() === "paid")
    });
    if(row && row.id){ const mm = mapLoad(); mm.miembros[key] = row.id; mapSave(mm); return row.id; }
    return null;
  }

  async function syncCourses(){ const courses = allLocalCourses(); for(const c of courses) await ensureCurso(c); return courses.length; }

  function getSessionLike(){
    try{ return loadJSON("cursapp_session_v1", {}) || {}; }catch(e){ return {}; }
  }

  function firstNonEmpty(){
    for(const v of arguments){
      const s = String(v == null ? "" : v).trim();
      if(s) return s;
    }
    return "";
  }

  function sessionEmailFallback(s){
    s = s || {};
    const direct = firstNonEmpty(s.email, s.userEmail, s.username, s.loginEmail, s.apoderadoEmail);
    if(direct) return direct.toLowerCase();
    const uid = firstNonEmpty(s.userId, s.id);
    return uid.includes("@") ? uid.toLowerCase() : "";
  }

  function currentRoleFallback(s){
    s = s || {};
    let r = String(firstNonEmpty(s.role, s.rol, localStorage.getItem("cursapp_active_role_v1"))).toLowerCase();
    const path = String(location.pathname || "").toLowerCase();
    if(!r && path.includes("presidente")) r = "presidente";
    if(!r && path.includes("tesorero")) r = "tesorero";
    if(!r && path.includes("apoderado")) r = "apoderado";
    if(r.includes("pres")) return "presidente";
    if(r.includes("tesor")) return "tesorero";
    if(r.includes("apod")) return "apoderado";
    return r || "apoderado";
  }

  function localCourseForSession(courseKey){
    try{
      const all = allLocalCourses();
      const found = all.find(x => normalizeCourseObj(x)?.courseKey === courseKey);
      if(found) return normalizeCourseObj(found);
    }catch(e){}
    try{
      const c = loadJSON("cursapp_course_v1", null);
      const nc = normalizeCourseObj(c);
      if(nc && nc.courseKey === courseKey) return nc;
    }catch(e){}
    return { courseKey, schoolName:"Colegio", regionName:"", comunaName:"", level:"", letter:"", year:null, jornada:"", inviteCode:"" };
  }

  function buildSessionFallbackProfiles(){
    const s = getSessionLike();
    const courseKey = firstNonEmpty(s.courseKey, s.course_key, localStorage.getItem("cursapp_active_course_v1"));
    const email = sessionEmailFallback(s);
    if(!courseKey || !email) return [];

    const course = localCourseForSession(courseKey);
    const name = firstNonEmpty(s.name, s.nombre, s.fullName, s.apoderadoName, email);
    const alumno = firstNonEmpty(s.alumno, s.nombre_alumno, s.nombreAlumno, s.studentName, s.student, "");
    const phone = firstNonEmpty(s.phone, s.telefono, "");
    const userId = firstNonEmpty(s.userId, s.id, email);
    const role = currentRoleFallback(s);

    const mkProfile = (rol)=>({
      profileId: [courseKey, email, rol, alumno || "sin-alumno"].join("|"),
      userId,
      role: rol,
      status: "aprobado",
      courseKey,
      inviteCode: course.inviteCode || "",
      course,
      email,
      apoderado: { name, alumno, email, phone },
      directiva: { name },
      activation: { required:true, status:"paid", paidAt:new Date().toISOString() },
      createdAt:new Date().toISOString(),
      __sessionFallback:true
    });

    const out = [];
    if(role === "presidente"){
      out.push(mkProfile("presidente"));
      // En Cursapp el presidente también opera como apoderado del curso.
      out.push(mkProfile("apoderado"));
    }else{
      out.push(mkProfile(role));
    }
    return out;
  }

  async function syncSessionFallbackMembers(){
    const profiles = buildSessionFallbackProfiles();
    let count = 0;
    for(const p of profiles){
      try{ await upsertMiembro(p); count++; }catch(e){ console.warn("Cursapp fallback miembro no insertado", e); }
    }
    return count;
  }

  async function syncUsersAndMembers(){
    const users = loadJSON("cursapp_users_v1", []);
    const profiles = loadJSON("cursapp_profiles_v1", []);
    let count = 0;
    if(Array.isArray(users)){ for(const u of users){ await ensureUsuario(u, null); count++; } }
    if(Array.isArray(profiles)){ for(const p of profiles){ await upsertMiembro(p); count++; } }
    // Blindaje Fase 2A: si onboarding/login no dejó perfiles locales, reconstruir desde sesión activa.
    count += await syncSessionFallbackMembers();
    return count;
  }

  function allTaskKeys(){
    const keys = [];
    try{ for(let i=0;i<localStorage.length;i++){ const k = localStorage.key(i); if(k && (k === "cursapp_tasks_v1" || /tasks_v1$/.test(k) || k.indexOf("tasks_v1") >= 0)) keys.push(k); } }catch(e){}
    return Array.from(new Set(keys));
  }

  async function syncCampaigns(){
    const activeCourseKey = String(localStorage.getItem("cursapp_active_course_v1") || "").trim();
    let count = 0;
    for(const key of allTaskKeys()){
      const tasks = loadJSON(key, []);
      if(!Array.isArray(tasks) || !tasks.length) continue;
      for(const t of tasks){
        if(!t) continue;
        const localId = String(t.id || t.taskId || t.campaignId || "").trim(); if(!localId) continue;
        const courseKey = String(t.courseKey || activeCourseKey || "").trim(); if(!courseKey) continue;
        let cursoId = mapLoad().cursos[courseKey];
        if(!cursoId){
          const current = allLocalCourses().find(c=>normalizeCourseObj(c)?.courseKey === courseKey) || { courseKey, course:{ schoolName:"Colegio", level:"", letter:"", year:null, jornada:"" } };
          cursoId = await ensureCurso(current);
        }
        if(!cursoId) continue;
        const m = mapLoad(); if(m.campanas[localId]) { count++; continue; }
        const body = {
          curso_id: cursoId,
          titulo: String(t.title || t.name || t.nombre || "Campaña").trim() || "Campaña",
          tipo: String(t.type || t.tipo || "single").toLowerCase().includes("mens") ? "monthly" : String(t.type || t.tipo || "single"),
          monto: Number(t.amount || t.monto || 0) || 0,
          fecha_inicio: cleanDate(t.startDate || t.fecha_inicio || t.inicio),
          fecha_vencimiento: cleanDate(t.dueDate || t.endDate || t.fecha_vencimiento || t.fin),
          meses: Number(t.months || t.meses || 1) || 1,
          obligatoria: (t.mandatoryParticipation !== undefined) ? !!t.mandatoryParticipation : (t.obligatoria !== false),
          estado: t.closed ? "cerrada" : (String(t.status || t.estado || "activa") || "activa")
        };
        let found = await selectOne("campanas", "curso_id=eq." + q(cursoId) + "&titulo=eq." + q(body.titulo) + "&select=id");
        let row = found || await insert("campanas", body);
        if(row && row.id){ const mm = mapLoad(); mm.campanas[localId] = row.id; mapSave(mm); count++; }
      }
    }
    return count;
  }

  async function hydrateActiveCourseFromSupabase(reason){
    const ck = activeCourseKey();
    if(!ck) return { hydrated:false, reason:"no-active-course" };

    const curso = await selectOne("cursos", "course_key=eq." + q(ck) + "&select=*");
    if(!curso || !curso.id) return { hydrated:false, reason:"course-not-found", courseKey:ck };

    // Guardar mapa curso local -> Supabase.
    try{ const mm = mapLoad(); mm.cursos[ck] = curso.id; mapSave(mm); }catch(e){}

    const rows = await sb("campanas?curso_id=eq." + q(curso.id) + "&estado=neq.eliminada&select=*&order=created_at.desc", { method:"GET" });
    const remoteTasks = (Array.isArray(rows) ? rows : []).map(taskFromSupabase);
    const tasksKey = (window.CURSAPP && typeof window.CURSAPP.scopedKey === "function")
      ? window.CURSAPP.scopedKey("tasks_v1")
      : "cursapp_" + ck + "_tasks_v1";
    const localTasks = loadJSON(tasksKey, []);
    const merged = mergeTasksById(Array.isArray(localTasks) ? localTasks : [], remoteTasks);
    const before = JSON.stringify(Array.isArray(localTasks) ? localTasks : []);
    const after = JSON.stringify(merged);
    // Siempre dejar el caché local exactamente igual a Supabase para el curso activo.
    // Si Supabase tiene 9 campañas, la UI debe mostrar 9, no 9 + locales antiguas.
    if(before !== after){
      saveJSON(tasksKey, merged);
      try{ localStorage.setItem("cursapp_supabase_campaigns_authoritative_v1", "1"); }catch(e){}
      try{ window.dispatchEvent(new CustomEvent("cursapp:dataChanged", { detail:{ key:tasksKey, source:"supabase-authoritative-hydrate", count:remoteTasks.length } })); }catch(e){}
      try{ window.dispatchEvent(new CustomEvent("cursapp:dataUpdated", { detail:{ key:tasksKey, source:"supabase-authoritative-hydrate", count:remoteTasks.length } })); }catch(e){}
    }

    const status = { hydrated:true, reason:reason||"manual", courseKey:ck, cursoId:curso.id, campanas:remoteTasks.length, at:new Date().toISOString() };
    try{ localStorage.setItem("cursapp_supabase_last_hydrate_v1", JSON.stringify(status)); }catch(e){}
    return status;
  }

  let timer = null;
  async function syncAll(reason){
    try{
      const cursos = await syncCourses();
      const miembros = await syncUsersAndMembers();
      const campanas = await syncCampaigns();
      log("ok", { reason: reason || "manual", cursos, miembros, campanas });
      try{ await hydrateActiveCourseFromSupabase(reason || "syncAll"); }catch(e){ console.warn("Cursapp Supabase hydrate", e); }
      try{ window.dispatchEvent(new CustomEvent("cursapp:supabaseSynced", { detail:{ cursos, miembros, campanas } })); }catch(e){}
    }catch(e){ log("error", { reason: reason || "manual", message: e && e.message ? e.message : String(e) }); }
  }
  function schedule(reason){ try{ if(timer) clearTimeout(timer); }catch(e){} timer = setTimeout(()=>syncAll(reason), 700); }
  function shouldSyncKey(k){ k = String(k || ""); return k === "cursapp_course_v1" || k === "cursapp_courses_v1" || k === "cursapp_users_v1" || k === "cursapp_profiles_v1" || k === "cursapp_enrollments_v1" || k.indexOf("tasks_v1") >= 0; }

  (function patchStorage(){
    try{
      if(window.__CURSAPP_SUPABASE_STORAGE_PATCHED_CORE_FIX__) return;
      const original = localStorage.setItem.bind(localStorage);
      localStorage.setItem = function(k,v){ original(k,v); if(shouldSyncKey(k)) schedule("setItem:" + k); };
      window.__CURSAPP_SUPABASE_STORAGE_PATCHED_CORE_FIX__ = true;
    }catch(e){}
  })();

  window.addEventListener("cursapp:dataChanged", function(ev){ const k = ev && ev.detail ? ev.detail.key : ""; if(shouldSyncKey(k)) schedule("event:" + k); });
  // Fase 2B: queda prohibido sincronizar datos operativos desde localStorage hacia Supabase.
  // El onboarding y los módulos productivos deben escribir directo en la BD.
  // Se conserva hydrateSupabase sólo para compatibilidad visual de pantallas legacy.
  window.CURSAPP.syncSupabase = async function(reason){
    log("disabled", { reason: reason || "manual", message:"localStorage->Supabase sync disabled in Fase 2B" });
    return { disabled:true, reason: reason || "manual" };
  };
  window.CURSAPP.hydrateSupabase = function(){ return hydrateActiveCourseFromSupabase("manual"); };
  window.CURSAPP.supabaseStatus = function(){ return loadJSON(LOG_KEY, null); };
  window.CURSAPP.supabaseHydrateStatus = function(){ return loadJSON("cursapp_supabase_last_hydrate_v1", null); };

  // Auto-sync desde localStorage DESACTIVADO.
  // if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", ()=>schedule("DOMContentLoaded"));
  // else schedule("load");
  // setTimeout(()=>hydrateActiveCourseFromSupabase("late-hydrate-1800").catch(()=>{}), 1800);
})();

/* ============================================================
   Cursapp · Fase 1D.4
   Supabase como fuente oficial de datos operacionales.
   - localStorage queda solo como caché/sesión.
   - Limpia cachés antiguas al cargar dashboards.
   - Hidrata curso, miembros, campañas y pagos desde Supabase.
   ============================================================ */
(function(){
  if(window.__CURSAPP_SUPABASE_OPERATIONAL_ONLY_1D4__) return;
  window.__CURSAPP_SUPABASE_OPERATIONAL_ONLY_1D4__ = true;

  const SB_CONFIG = window.CURSAPP_SUPABASE || {};
  const SB_URL = SB_CONFIG.url;
  const SB_KEY = SB_CONFIG.publishableKey;
  const STATUS_KEY = "cursapp_supabase_operational_only_status_v1";

  function parseJSON(v, fallback){ try{ return v ? JSON.parse(v) : fallback; }catch(e){ return fallback; } }
  function loadJSON(k, fallback){ try{ return parseJSON(localStorage.getItem(k), fallback); }catch(e){ return fallback; } }
  function saveJSON(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function q(v){ return encodeURIComponent(String(v == null ? "" : v)); }
  function normEmail(v){ return String(v || "").toLowerCase().trim(); }
  function normEstado(v){
    const s = String(v || "").toLowerCase().trim();
    if(["aprobado","aprobada","approved","activo","activa"].includes(s)) return "approved";
    if(["pendiente","pending","solicitado","solicitada"].includes(s)) return "pending";
    if(["rechazado","rechazada","rejected"].includes(s)) return "rejected";
    return s || "approved";
  }
  function uid(prefix){ return `${prefix||"id"}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`; }
  function ymFromISO(iso){ const s = String(iso||""); return s.length >= 7 ? s.slice(0,7) : ""; }

  async function sb(path, opts){
    if(window.CURSAPP_SUPABASE && typeof window.CURSAPP_SUPABASE.request === "function"){
      const data = await window.CURSAPP_SUPABASE.request(path, opts);
      return Array.isArray(data) ? data : (data ? [data] : []);
    }
    const res = await fetch(SB_URL + "/rest/v1/" + path, {
      method: (opts && opts.method) || "GET",
      headers: Object.assign({
        "apikey": SB_KEY,
        "Authorization": "Bearer " + SB_KEY,
        "Content-Type": "application/json",
        "Prefer": "return=representation"
      }, (opts && opts.headers) || {}),
      body: opts && opts.body
    });
    const text = await res.text();
    let data = null;
    try{ data = text ? JSON.parse(text) : null; }catch(e){ data = text; }
    if(!res.ok){
      const msg = (data && (data.message || data.error || data.hint)) || text || ("HTTP " + res.status);
      throw new Error(msg);
    }
    return Array.isArray(data) ? data : (data ? [data] : []);
  }

  function getSession(){ return loadJSON("cursapp_session_v1", null) || {}; }
  function activeCourseKey(){
    const s = getSession();
    return String(s.courseKey || localStorage.getItem("cursapp_active_course_v1") || "").trim();
  }
  function scopedKey(base){
    if(window.CURSAPP && typeof window.CURSAPP.scopedKey === "function") return window.CURSAPP.scopedKey(base);
    const ck = activeCourseKey() || "global";
    return "cursapp_" + ck + "_" + base;
  }

  function clearOperationalCache(){
    // Fase 2A SAFE: no borrar caché local antes de confirmar que Supabase tiene datos.
    // Esto evita que usuarios/perfiles/enrolamientos desaparezcan si la BD responde vacía.
    return;
    // Evita que Safari/Chrome muestren datos antiguos antes de hidratar desde BD.
    const keep = new Set([
      "cursapp_session_v1",
      "cursapp_active_role_v1",
      "cursapp_active_course_v1",
      "cursapp_active_profile_v1",
      "cursapp_nav_tab_v1",
      "cursapp_nav_at_v1",
      STATUS_KEY
    ]);
    const patterns = [
      /^cursapp_users_v1$/,
      /^cursapp_profiles_v1$/,
      /^cursapp_enrollments_v1$/,
      /^cursapp_course_v1$/,
      /^cursapp_courses_v1$/,
      /^cursapp_.*_(tasks|payments|expenses|monthly_reports|receipts|enrollments|optout)_v1$/,
      /^cursapp_(tasks|payments|expenses|monthly_reports|receipts|enrollments|optout)_v1$/,
      /^(campanas|cobros|pagos|usuarios|dashboardData)$/
    ];
    try{
      const keys = [];
      for(let i=0;i<localStorage.length;i++) keys.push(localStorage.key(i));
      keys.filter(Boolean).forEach(k=>{
        if(keep.has(k)) return;
        if(patterns.some(rx=>rx.test(k))) localStorage.removeItem(k);
      });
    }catch(e){}
  }

  function courseObject(row){
    row = row || {};
    const colegio = row.colegios || {};
    return {
      courseKey: row.course_key || row.id || "",
      id: row.id || "",
      schoolId: colegio.rbd || "",
      schoolName: colegio.nombre || row.nombre || "Colegio",
      regionName: colegio.region || "",
      comunaName: colegio.comuna || "",
      level: row.nivel || "",
      letter: row.letra || "",
      year: row.anio || "",
      jornada: row.jornada || "",
      inviteCode: row.invite_code || "",
      totalAlumnos: Number(row.total_alumnos || 0) || 0,
      total_alumnos: Number(row.total_alumnos || 0) || 0
    };
  }

  function taskFromCampana(row, courseKey){
    return {
      id: row.id,
      remoteId: row.id,
      fromSupabase: true,
      courseKey,
      title: row.titulo || "Campaña",
      name: row.titulo || "Campaña",
      amount: Number(row.monto || 0),
      monto: Number(row.monto || 0),
      goal: Number(row.goal_total || row.meta || 0),
      goalTotal: Number(row.goal_total || row.meta || 0),
      goal_total: Number(row.goal_total || row.meta || 0),
      meta: Number(row.meta || row.goal_total || 0),
      type: String(row.tipo || "single").toLowerCase().includes("month") || String(row.tipo || "").toLowerCase().includes("mens") ? "monthly" : "single",
      months: Number(row.meses || 1) || 1,
      startDate: row.fecha_inicio || "",
      dueDate: row.fecha_vencimiento || "",
      endDate: row.fecha_vencimiento || "",
      mandatoryParticipation: row.obligatoria !== false,
      status: row.estado || "activa",
      closed: String(row.estado || "").toLowerCase() === "cerrada",
      createdAt: row.created_at || ""
    };
  }

  function paymentFromRow(row, campanasById, miembrosById, courseKey){
    const camp = campanasById[String(row.campana_id||"")] || {};
    const mem = miembrosById[String(row.miembro_id||"")] || {};
    const email = normEmail(mem.email || "");
    const estado = String(row.estado || "pendiente").toLowerCase();
    const paid = ["pagado","paid","conciliado"].includes(estado);
    const optedOut = ["no_participa","no participa","opted_out","excluido","excluida"].includes(estado);
    return {
      id: row.id,
      remoteId: row.id,
      fromSupabase: true,
      paymentKey: [courseKey, row.campana_id, row.miembro_id, row.periodo || ymFromISO(row.fecha_vencimiento || "")].join("|"),
      courseKey,
      fromTaskId: row.campana_id || "",
      campaignId: row.campana_id || "",
      campana_id: row.campana_id || "",
      apoderadoKey: email || row.miembro_id || "",
      apoderadoId: email || row.miembro_id || "",
      apoderadoEmail: email,
      email,
      alumnoId: mem.id || row.miembro_id || "",
      guardianName: mem.nombre_apoderado || "",
      studentName: mem.nombre_alumno || "",
      alumno: mem.nombre_alumno || "",
      concept: camp.titulo || "Pago",
      title: camp.titulo || "Pago",
      amount: Number(row.monto || 0),
      obligationAmount: Number(row.monto || 0),
      paidAmount: Number(row.monto_pagado || 0),
      monto_pagado: Number(row.monto_pagado || 0),
      amountRemaining: optedOut ? 0 : Math.max(0, Number(row.monto || 0) - Number(row.monto_pagado || 0)),
      monto: Number(row.monto || 0),
      status: optedOut ? "opted_out" : (paid ? "paid" : (Number(row.monto_pagado || 0) > 0 ? "partial" : "pending")),
      estado: row.estado || "pendiente",
      dueDate: row.fecha_vencimiento || "",
      period: row.periodo || ymFromISO(row.fecha_vencimiento || ""),
      paidAt: row.paid_at || "",
      paymentMethod: row.metodo_pago || "",
      metodo_pago: row.metodo_pago || "",
      conciliationStatus: row.conciliacion_estado || "",
      conciliacion_estado: row.conciliacion_estado || "",
      reconciledBy: row.conciliado_por || "",
      collectionChannel: row.canal_recaudacion || "",
      createdAt: row.created_at || ""
    };
  }

  async function hydrateOperationalFromSupabase(reason){
    const guardian = await window.MX_GUARDIAN_CONTEXT?.ready;
    if(guardian === false) return { ok:false, reason:"guardian-access" };
    const linked = guardian && !guardian.is_primary;
    const ck = guardian?.course_key || activeCourseKey();
    if(!ck) return { ok:false, reason:"no-active-course" };

    // 1) Curso actual.
    const cursos = linked ? [{ id:guardian.course_id, course_key:guardian.course_key, nombre:guardian.course_name,
      colegios:{ nombre:guardian.school_name }, nivel:guardian.level, letra:guardian.letter, anio:guardian.school_year }]
      : await sb("cursos?course_key=eq." + q(ck) + "&select=*,colegios(*)&limit=1");
    const curso = cursos[0];
    if(!curso || !curso.id) return { ok:false, reason:"course-not-found", courseKey:ck };
    const course = courseObject(curso);

    // 2) Datos oficiales del curso.
    const [usuariosRows, miembrosRows, campanasRows, pagosRows, avisosRows] = await Promise.all([
      linked ? [] : sb("usuarios?select=*&order=created_at.desc"),
      linked ? [{ id:guardian.member_id, curso_id:guardian.course_id, rol:"apoderado",
        usuario_id:guardian.user.id, email:guardian.user.email, nombre_alumno:guardian.student_name, estado:"aprobado" }]
        : sb("miembros_curso?curso_id=eq." + q(curso.id) + "&select=*&order=created_at.desc"),
      sb("campanas?curso_id=eq." + q(curso.id) + "&select=*&order=created_at.desc"),
      linked ? window.MX_GUARDIAN_CONTEXT.payments(guardian.member_id)
        : sb("pagos?curso_id=eq." + q(curso.id) + "&estado=neq.anulado&select=*&order=created_at.desc"),
      sb("avisos_curso?curso_id=eq." + q(curso.id) + "&visible=eq.true&select=*&order=created_at.desc")
    ]);

    const usersById = {};
    usuariosRows.forEach(u=>{ if(u && u.id) usersById[String(u.id)] = u; });

    // 3) Filtrar miembros válidos y deduplicar por curso+usuario+rol.
    const seen = new Set();
    const miembros = [];
    (miembrosRows || []).forEach(m=>{
      if(!m || !m.id || !m.curso_id || !m.rol) return;
      const u = usersById[String(m.usuario_id||"")] || {};
      const email = normEmail(m.email || u.email || "");
      const role = String(m.rol||"").toLowerCase();
      // Los alumnos importados pueden existir sin cuenta/email todavía.
      // Se mantienen en el universo del curso para métricas, deudas y campañas.
      if(!m.usuario_id && !email && !(role === "apoderado" && String(m.nombre_alumno||"").trim())) return;
      // Una misma cuenta puede representar varios alumnos del mismo curso.
      // La identidad canonica de cada membresia es su ID, no usuario+rol.
      const key = [m.curso_id, m.id].join("|");
      if(seen.has(key)) return;
      seen.add(key);
      miembros.push(Object.assign({}, m, { email, __usuario:u }));
    });

    const profiles = miembros.map(m=>{
      const role = String(m.rol || "apoderado").toLowerCase();
      const u = m.__usuario || {};
      const name = m.nombre_apoderado || u.nombre || m.email || "";
      return {
        profileId: m.id,
        userId: m.usuario_id || m.email || "",
        role,
        status: normEstado(m.estado),
        courseKey: ck,
        course,
        apoderado: role === "apoderado" ? {
          name,
          alumno: m.nombre_alumno || "",
          alumnoId: m.id,
          email: m.email || u.email || "",
          phone: u.telefono || ""
        } : null,
        directiva: role !== "apoderado" ? { name } : null,
        activation: { required:true, status:m.activacion_pagada ? "paid" : "unpaid", paidAt:m.activacion_pagada ? (m.updated_at || m.created_at || "") : "" },
        createdAt: m.created_at || ""
      };
    });

    const enrollments = miembros
      .filter(m=>String(m.rol || "").toLowerCase() === "apoderado")
      .map(m=>({
        id: m.id,
        profileId: m.id,
        courseKey: ck,
        cursoId: m.curso_id,
        miembroId: m.id,
        userId: m.usuario_id || "",
        email: m.email || "",
        apoderadoEmail: m.email || "",
        apoderadoName: m.nombre_apoderado || (m.__usuario && m.__usuario.nombre) || m.email || "",
        name: m.nombre_apoderado || (m.__usuario && m.__usuario.nombre) || m.email || "",
        alumno: m.nombre_alumno || "",
        phone: (m.__usuario && m.__usuario.telefono) || "",
        status: normEstado(m.estado),
        activationStatus: m.activacion_pagada ? "paid" : "unpaid",
        createdAt: m.created_at || ""
      }));

    const campanasById = {};
    (campanasRows || []).forEach(c=>{ if(c && c.id) campanasById[String(c.id)] = c; });
    const activeCampaignRows = (campanasRows || []).filter(c=>String(c && c.estado || "").toLowerCase() !== "eliminada");
    const deletedCampaignRows = (campanasRows || []).filter(c=>String(c && c.estado || "").toLowerCase() === "eliminada");
    const tasks = activeCampaignRows.map(c=>taskFromCampana(c, ck));
    const deletedTasks = deletedCampaignRows.map(c=>Object.assign(taskFromCampana(c, ck), {
      status:"eliminada", estado:"eliminada", deletedAt:c.deleted_at || "", deletedBy:c.deleted_by || ""
    }));
    const activeCampaignIds = new Set(activeCampaignRows.map(c=>String(c.id)));
    const miembrosById = {};
    miembros.forEach(m=>{ miembrosById[String(m.id)] = m; });
    const payments = (pagosRows || []).filter(p=>p && (activeCampaignIds.has(String(p.campana_id || "")) ||
      (guardian && ["pagado","paid","conciliado"].includes(String(p.estado || "").toLowerCase())))).map(p=>paymentFromRow(p, campanasById, miembrosById, ck));
    const avisos = (avisosRows || []).filter(a=>a && a.visible !== false && (!a.expira_en || new Date(a.expira_en).getTime() >= Date.now())).map(a=>({
      id:a.id, fromSupabase:true, courseKey:ck, title:a.titulo || "", message:a.mensaje || "",
      priority:a.prioridad || "normal", type:a.tipo || "general", requiresConfirmation:!!a.requiere_confirmacion,
      expiresAt:a.expira_en || "", createdAt:a.created_at || ""
    }));

    // 4) Escribir caché oficial para pantallas legacy, reemplazando todo lo local.
    const courseObj = { courseKey:ck, inviteCode:course.inviteCode || curso.invite_code || "", course, createdAt:curso.created_at || "", createdByRole:"supabase" };
    saveJSON("cursapp_course_v1", courseObj);
    saveJSON("cursapp_courses_v1", [Object.assign({ courseKey:ck, inviteCode:course.inviteCode || "" }, course)]);

    // SAFE HYDRATE: no pisar usuarios/perfiles/enrolamientos locales con arrays vacíos.
    // Si la BD viene vacía por una carrera de sincronización, conservamos la sesión local y
    // dejamos que syncSessionFallbackMembers() repueble usuarios/miembros_curso.
    if((usuariosRows || []).length){
      saveJSON("cursapp_users_v1", usuariosRows.map(u=>({ userId:u.id, email:u.email, name:u.nombre || u.email || "", phone:u.telefono || "", createdAt:u.created_at || "" })));
    }
    const currentPath = String(location.pathname || "").toLowerCase();
    const isApoderadoPage = currentPath.includes("apoderado");
    if(isApoderadoPage){
      // En Apoderado, conservar exclusivamente las asociaciones creadas por el login.
      // Los alumnos importados sin usuario siguen disponibles para Directiva/métricas,
      // pero nunca pasan a ser "hijos" visibles del apoderado.
      const existingProfiles = loadJSON("cursapp_profiles_v1", []);
      const existingEnrollments = loadJSON("cursapp_enrollments_v1", []);
      const session = getSession();
      const sessionEmail = normEmail(session.email || session.userEmail || session.userId || "");
      const activeMiembro = guardian?.member_id || session.activeMiembro ||
        localStorage.getItem("cursapp_active_miembro_id_v1") || "";
      const safeProfiles = (Array.isArray(existingProfiles) ? existingProfiles : []).filter(p=>{
        if(String(p?.role || "").toLowerCase() !== "apoderado") return true;
        const email = normEmail(p?.apoderado?.email || p?.email || "");
        const mid = String(p?.supabase?.miembro_id || p?.miembro_id || p?.profileId || p?.id || "");
        return (sessionEmail && email === sessionEmail) || (activeMiembro && mid === activeMiembro);
      });
      const safeEnrollments = (Array.isArray(existingEnrollments) ? existingEnrollments : []).filter(e=>{
        const email = normEmail(e?.email || e?.apoderadoEmail || "");
        const mid = String(e?.miembroId || e?.profileId || e?.id || "");
        return (sessionEmail && email === sessionEmail) || (activeMiembro && mid === activeMiembro);
      });
      if(safeProfiles.length) saveJSON("cursapp_profiles_v1", safeProfiles);
      if(safeEnrollments.length){
        saveJSON("cursapp_enrollments_v1", safeEnrollments);
        saveJSON(scopedKey("enrollments_v1"), safeEnrollments);
      }
    }else{
      if((profiles || []).length) saveJSON("cursapp_profiles_v1", profiles);
      if((enrollments || []).length){
        saveJSON("cursapp_enrollments_v1", enrollments);
        saveJSON(scopedKey("enrollments_v1"), enrollments);
      }
    }

    saveJSON(scopedKey("tasks_v1"), tasks);
    saveJSON(scopedKey("deleted_tasks_v1"), deletedTasks);
    saveJSON(scopedKey("avisos_v2"), avisos);
    // Supabase es la fuente oficial: una respuesta vacía válida limpia la caché.
    saveJSON(scopedKey("payments_v1"), payments);
    saveJSON("cursapp_payments_v1", payments);
    saveJSON("cursapp_tasks_v1", tasks);
    saveJSON("cursapp_deleted_tasks_v1", deletedTasks);
    saveJSON("cursapp_avisos_v2", avisos);

    // Canonical in-memory snapshot. A failed or incomplete hydration never publishes state.
    window.MICURSOX_OPERATIONAL_FINANCE_STATE = Object.freeze({
      source:"supabase", courseId:String(curso.id), courseKey:ck,
      tasks:tasks.slice(), payments:payments.slice(), studentTotal:enrollments.length,
      loadedAt:new Date().toISOString()
    });
    const status = { ok:true, reason:reason||"manual", courseKey:ck, cursoId:curso.id, usuarios:usuariosRows.length, miembros:miembros.length, apoderados:enrollments.length, campanas:tasks.length, eliminadas:deletedTasks.length, pagos:payments.length, avisos:avisos.length, at:new Date().toISOString() };
    saveJSON(STATUS_KEY, status);
    try{ window.dispatchEvent(new CustomEvent("cursapp:dataChanged", { detail:{ key:"supabase-operational", source:"supabase", status } })); }catch(e){}
    try{ window.dispatchEvent(new CustomEvent("cursapp:dataUpdated", { detail:{ key:"supabase-operational", source:"supabase", status } })); }catch(e){}
    return status;
  }

  window.CURSAPP = window.CURSAPP || {};
  window.CURSAPP.clearOperationalCache = clearOperationalCache;
  window.CURSAPP.hydrateOperationalFromSupabase = hydrateOperationalFromSupabase;
  window.CURSAPP.operationalStatus = function(){ return loadJSON(STATUS_KEY, null); };

  // En páginas de negocio, limpiar caché antigua antes del primer render.
  const path = String(location.pathname || "").toLowerCase();
  const businessPage = /presidente|apoderado|tesorero|admin/.test(path);
  if(businessPage){
    clearOperationalCache();
    const run = ()=>hydrateOperationalFromSupabase("page-load").catch(e=>{
      saveJSON(STATUS_KEY, { ok:false, reason:"error", message:e && e.message ? e.message : String(e), at:new Date().toISOString() });
      console.warn("Cursapp Supabase operational hydrate", e);
    });
    if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once:true });
    else run();
  }
})();


/* ============================================================
   Cursapp · Fase 2A Pagos Supabase
   - Supabase es fuente oficial de pagos.
   - Genera pagos pendientes faltantes para campañas obligatorias.
   - Permite marcar pagos como pagados desde Webpay o conciliación manual.
   ============================================================ */
(function(){
  if(window.__CURSAPP_FASE2A_PAGOS_SUPABASE__) return;
  window.__CURSAPP_FASE2A_PAGOS_SUPABASE__ = true;

  const SB_CONFIG = window.CURSAPP_SUPABASE || {};
  const SB_URL = SB_CONFIG.url;
  const SB_KEY = SB_CONFIG.publishableKey;
  const STATUS_KEY = "cursapp_fase2a_pagos_status_v1";

  const q = (v)=> encodeURIComponent(String(v == null ? "" : v));
  const todayISO = ()=> new Date().toISOString().slice(0,10);
  const ymFromISO = (v)=> String(v||"").slice(0,7) || todayISO().slice(0,7);
  const norm = (v)=> String(v||"").toLowerCase().trim();
  const isUuid = (v)=> /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v||""));

  function saveStatus(status, detail){
    try{ localStorage.setItem(STATUS_KEY, JSON.stringify({status, detail:detail||{}, at:new Date().toISOString()})); }catch(e){}
  }
  async function sb(path, opts){
    if(window.CURSAPP_SUPABASE && typeof window.CURSAPP_SUPABASE.request === "function"){
      const data = await window.CURSAPP_SUPABASE.request(path, opts);
      return Array.isArray(data) ? data : (data ? [data] : []);
    }
    const headers = Object.assign({
      apikey: SB_KEY,
      Authorization: "Bearer " + SB_KEY,
      "Content-Type": "application/json",
      Prefer: "return=representation"
    }, (opts && opts.headers) || {});
    const res = await fetch(SB_URL + "/rest/v1/" + path, Object.assign({}, opts || {}, { headers }));
    const txt = await res.text();
    let data = null;
    try{ data = txt ? JSON.parse(txt) : null; }catch(e){ data = txt; }
    if(!res.ok){
      const msg = (data && (data.message || data.error || data.hint || data.details)) || txt || ("HTTP " + res.status);
      throw new Error(msg);
    }
    return Array.isArray(data) ? data : (data ? [data] : []);
  }
  function getSession(){ try{ return JSON.parse(localStorage.getItem("cursapp_session_v1") || "null") || {}; }catch(e){ return {}; } }
  function activeCourseKey(){
    const s = getSession();
    return String(s.courseKey || s.course_key || "").trim();
  }
  async function getCurso(){
    const ck = activeCourseKey();
    if(!ck) return null;
    const rows = await sb("cursos?course_key=eq." + q(ck) + "&select=*&limit=1");
    return rows[0] || null;
  }
  function isApprovedApoderado(m){
    if(norm(m.rol) !== "apoderado") return false;
    return ["aprobado","aprobada","approved","activo","activa"].includes(norm(m.estado));
  }
  function isCampanaActive(c){
    const st = norm(c.estado || "activa");
    return !(st === "cerrada" || st === "closed" || st === "eliminada" || st === "eliminado" || st === "cancelada" || st === "cancelado");
  }
  function isMonthlyCampana(c){
    const t = norm(c.tipo || "single");
    return t.includes("month") || t.includes("mens") || t === "monthly";
  }
  function addMonthsDateISO(baseISO, add){
    const raw = String(baseISO || todayISO()).slice(0,10);
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if(!m) return raw;
    const y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo + Number(add||0), d));
    return dt.toISOString().slice(0,10);
  }
  function paymentSlotsForCampana(camp){
    const months = Math.max(1, Number(camp.meses || 1) || 1);
    const amount = Number(camp.monto || 0) || 0;
    if(!isMonthlyCampana(camp)){
      const due = camp.fecha_vencimiento || camp.fecha_inicio || todayISO();
      return [{ amount, dueDate: due, periodo: ymFromISO(due || camp.created_at), cuota:1 }];
    }
    const start = camp.fecha_inicio || todayISO();
    const out = [];
    for(let i=0;i<months;i++){
      const due = addMonthsDateISO(start, i);
      out.push({ amount, dueDate: due, periodo: ymFromISO(due), cuota:i+1 });
    }
    return out;
  }
  async function ensurePagosPendientes(cursoId){
    if(!cursoId) return {inserted:0, campanas:0, miembros:0};
    const [campanas, miembros, pagos] = await Promise.all([
      sb("campanas?curso_id=eq." + q(cursoId) + "&select=*&order=created_at.desc"),
      sb("miembros_curso?curso_id=eq." + q(cursoId) + "&select=*&order=created_at.desc"),
      sb("pagos?curso_id=eq." + q(cursoId) + "&select=id,campana_id,miembro_id,periodo")
    ]);
    const aps = miembros.filter(isApprovedApoderado);
    const existing = new Set(pagos.map(p=> [String(p.campana_id||""), String(p.miembro_id||""), String(p.periodo||"")].join("|")));
    let inserted = 0;
    for(const camp of campanas.filter(isCampanaActive)){
      // No crear deuda automática para campañas voluntarias ni campañas aún sin monto.
      if(camp.obligatoria === false || Number(camp.monto||0) <= 0) continue;
      const slots = paymentSlotsForCampana(camp);
      const isMonthly = isMonthlyCampana(camp);
      for(const m of aps){
        if(!camp.id || !m.id) continue;
        for(const slot of slots){
          const key = [String(camp.id), String(m.id), String(slot.periodo||"")].join("|");
          const anySingleExisting = !isMonthly && pagos.some(p =>
            String(p.campana_id||"")===String(camp.id) && String(p.miembro_id||"")===String(m.id)
          );
          if(existing.has(key) || anySingleExisting) continue;
          const body = {
            curso_id: cursoId,
            campana_id: camp.id,
            miembro_id: m.id,
            monto: Number(slot.amount || 0) || 0,
            monto_pagado: 0,
            estado: "pendiente",
            fecha_vencimiento: slot.dueDate || null,
            periodo: slot.periodo || ymFromISO(slot.dueDate || camp.created_at)
          };
          await sb("pagos", { method:"POST", body: JSON.stringify(body) });
          existing.add(key);
          inserted++;
        }
      }
    }
    return {inserted, campanas:campanas.length, miembros:aps.length};
  }
  async function markPaid(paymentId, opts){
    if(!paymentId || !isUuid(paymentId)) return null;
    const amount = Number(opts?.amount || 0) || null;
    const method = String(opts?.method || opts?.paymentMethod || "webpay").toLowerCase();
    const body = {
      estado: "pagado",
      paid_at: opts?.paidAt || new Date().toISOString(),
      metodo_pago: method,
      conciliacion_estado: (opts?.conciliated || ["webpay","transbank"].includes(method)) ? "conciliado" : "pendiente"
    };
    if(amount != null) body.monto_pagado = amount;
    const rows = await sb("pagos?id=eq." + q(paymentId), { method:"PATCH", body: JSON.stringify(body) });
    // A zero-row update can mean RLS denied the operation; never fabricate success.
    const paidRow = Array.isArray(rows) ? rows[0] : null;
    if(!paidRow || String(paidRow.id)!==String(paymentId)) throw new Error("Supabase no confirmó la actualización del pago.");
    try{ if(window.CURSAPP && typeof window.CURSAPP.hydrateOperationalFromSupabase === "function") await window.CURSAPP.hydrateOperationalFromSupabase("fase2a-mark-paid"); }catch(e){}
    try{
      if(window.CURSAPP_NOTIFICATIONS && typeof window.CURSAPP_NOTIFICATIONS.notifyPaymentToDirectiva === "function"){
        await window.CURSAPP_NOTIFICATIONS.notifyPaymentToDirectiva(paidRow, { amount: amount, method: body.metodo_pago, paymentId: paymentId });
      }
    }catch(e){ console.warn("No se pudo notificar pago a directiva", e); }
    return paidRow || null;
  }
  async function reconcilePayments(paymentIds, opts){
    const ids = (Array.isArray(paymentIds)?paymentIds:[]).filter(isUuid);
    const updated = [];
    for(const id of ids){
      const current = await sb("pagos?id=eq."+q(id)+"&select=id,monto,monto_pagado,paid_at,metodo_pago&limit=1");
      const row = current[0] || {};
      const alreadyPaid = Number(row.monto_pagado||0);
      const body = {
        estado:"pagado",
        monto_pagado:alreadyPaid>0 ? alreadyPaid : Number(row.monto||0),
        paid_at:row.paid_at || new Date().toISOString(),
        metodo_pago:opts?.method||row.metodo_pago||"manual",
        conciliacion_estado:"conciliado"
      };
      const rows = await sb("pagos?id=eq."+q(id),{method:"PATCH",body:JSON.stringify(body)});
      updated.push(rows[0]||Object.assign({id},body));
    }
    try{ if(window.CURSAPP && typeof window.CURSAPP.hydrateOperationalFromSupabase === "function") await window.CURSAPP.hydrateOperationalFromSupabase("tesorero-conciliacion"); }catch(e){}
    return updated;
  }
  async function reversePaymentReconciliation(paymentId, opts){
    if(!paymentId || !isUuid(paymentId)) throw new Error("Pago inválido");
    const reason = String(opts?.reason || "").trim();
    const rows = await sb("rpc/reverse_payment_reconciliation", {
      method:"POST",
      body:JSON.stringify({p_payment_id:paymentId,p_reason:reason||null})
    });
    try{
      if(window.CURSAPP && typeof window.CURSAPP.hydrateOperationalFromSupabase === "function"){
        await window.CURSAPP.hydrateOperationalFromSupabase("tesorero-anula-conciliacion");
      }
    }catch(e){}
    if(Array.isArray(rows)) return rows[0] || null;
    return rows || null;
  }


  function getActiveProfileForOptOut(){
    try{
      const activeProfileId = String(localStorage.getItem("cursapp_active_profile_v1") || "").trim();
      const profiles = JSON.parse(localStorage.getItem("cursapp_profiles_v1") || "[]");
      if(activeProfileId && Array.isArray(profiles)){
        const byId = profiles.find(p => String(p?.profileId || p?.id || "") === activeProfileId);
        if(byId) return byId;
      }
      const s = getSession();
      const ck = activeCourseKey();
      const email = norm(s.email || s.userEmail || (String(s.userId||"").includes("@") ? s.userId : ""));
      if(Array.isArray(profiles)){
        return profiles.find(p => String(p?.courseKey||"") === ck && norm(p?.apoderado?.email || p?.email || p?.user?.email || "") === email && norm(p?.role || p?.user?.role || "") === "apoderado") || null;
      }
    }catch(e){}
    return null;
  }

  async function findCurrentApoderadoMember(cursoId){
    const s = getSession();
    const prof = getActiveProfileForOptOut();
    const profileId = String(prof?.profileId || prof?.id || "").trim();
    const sessionUserId = String(s.userId || s.id || "").trim();
    const email = norm(
      prof?.apoderado?.email || prof?.email || prof?.user?.email ||
      s.email || s.userEmail || (String(s.userId||"").includes("@") ? s.userId : "")
    );

    // 1) Mejor caso: el perfil activo ya es el id real de miembros_curso.
    if(profileId && isUuid(profileId)){
      const rows = await sb("miembros_curso?id=eq." + q(profileId) + "&curso_id=eq." + q(cursoId) + "&rol=eq.apoderado&select=id,email,usuario_id&limit=1");
      if(rows[0]) return rows[0];
    }

    // 2) Email del apoderado.
    if(email){
      const rows = await sb("miembros_curso?curso_id=eq." + q(cursoId) + "&email=eq." + q(email) + "&rol=eq.apoderado&select=id,email,usuario_id&limit=1");
      if(rows[0]) return rows[0];
    }

    // 3) usuario_id si la sesión viene con UUID.
    if(sessionUserId && isUuid(sessionUserId)){
      const rows = await sb("miembros_curso?curso_id=eq." + q(cursoId) + "&usuario_id=eq." + q(sessionUserId) + "&rol=eq.apoderado&select=id,email,usuario_id&limit=1");
      if(rows[0]) return rows[0];
    }

    throw new Error("No encontré miembro apoderado para marcar No participo");
  }

  async function markCampaignOptOut(campanaId, optedOut){
    const curso = await getCurso();
    if(!curso || !curso.id || !isUuid(campanaId)) return null;

    const miembro = await findCurrentApoderadoMember(curso.id);
    if(!miembro || !miembro.id) throw new Error("No encontré miembro apoderado");

    // Asegura que existan las cuotas antes de marcarlas, especialmente en campañas mensuales no obligatorias.
    try{ await ensurePagosPendientes(curso.id); }catch(e){ console.warn("ensurePagosPendientes optout", e); }

    const rows = await sb("pagos?curso_id=eq." + q(curso.id) + "&campana_id=eq." + q(campanaId) + "&miembro_id=eq." + q(miembro.id) + "&select=id,estado");
    let updated = 0;
    for(const p of rows){
      const st = norm(p.estado);
      if(["pagado","paid","conciliado"].includes(st)) continue;
      await sb("pagos?id=eq." + q(p.id), { method:"PATCH", body: JSON.stringify({ estado: optedOut ? "no_participa" : "pendiente" }) });
      updated++;
    }
    try{ if(window.CURSAPP && typeof window.CURSAPP.hydrateOperationalFromSupabase === "function") await window.CURSAPP.hydrateOperationalFromSupabase("fase2b-optout"); }catch(e){}
    return { updated, miembroId: miembro.id };
  }
  async function syncPaidLocalPayment(payment){
    if(!payment) return null;
    const id = payment.remoteId || payment.id;
    if(isUuid(id)){
      const currentRows = await sb("pagos?id=eq." + q(id) + "&select=id,estado,monto_pagado,paid_at,metodo_pago,conciliacion_estado&limit=1");
      const current = currentRows[0];
      if(current && ["pagado","paid","conciliado"].includes(norm(current.estado))){
        // Supabase is authoritative for already-paid rows. Never rewrite reconciliation
        // state, payment date or amount from legacy/local cache.
        return current;
      }
      if(!current) throw new Error("Pago no encontrado en Supabase.");
      return markPaid(id, {
        amount: payment.paidAmount ?? payment.monto_pagado ?? payment.amount ?? payment.monto,
        method: payment.paymentMethod || payment.paidWith || "manual",
        paidAt: payment.paidAt || undefined
      });
    }

    const curso = await getCurso();
    if(!curso || !curso.id) return null;
    const email = norm(payment.apoderadoEmail || payment.email || payment.apoderadoKey || payment.apoderadoId || "");
    const campanaId = payment.campana_id || payment.campaignId || payment.fromTaskId || "";
    if(!email || !campanaId || !isUuid(campanaId)) return null;
    const miembros = await sb("miembros_curso?curso_id=eq." + q(curso.id) + "&email=eq." + q(email) + "&rol=eq.apoderado&select=id&limit=1");
    const miembro = miembros[0];
    if(!miembro || !miembro.id) return null;
    // A legacy local identifier is not sufficient to choose an installment.
    // Never update the first arbitrary payment of a monthly campaign.
    const period = String(payment.period || "").trim();
    const query = "pagos?curso_id=eq." + q(curso.id) + "&campana_id=eq." + q(campanaId) +
      "&miembro_id=eq." + q(miembro.id) + (period ? "&periodo=eq." + q(period) : "") +
      "&select=id,estado,monto_pagado,paid_at,metodo_pago,conciliacion_estado&limit=2";
    const existentes = await sb(query);
    if(existentes.length !== 1) throw new Error("Obligación ambigua o inexistente; selecciona una cuota válida en Supabase.");
    if(existentes[0]){
      const current=existentes[0];
      if(["pagado","paid","conciliado"].includes(norm(current.estado))) return current;
      return markPaid(current.id, {
        amount: payment.paidAmount ?? payment.monto_pagado ?? payment.amount ?? payment.monto,
        method: payment.paymentMethod || payment.paidWith || "manual",
        paidAt: payment.paidAt || undefined
      });
    }
    // Creation of new obligations belongs to the server-side enrollment flow.
    throw new Error("No existe una obligación única que se pueda pagar.");

  }
  async function syncPaidLocalPayments(){
    // Fase 2B: Supabase is authoritative for operational payments.
    // Never replay legacy/localStorage payment cache back into the database.
    return {synced:0, disabled:true, source:"supabase-authoritative"};
  }
  async function refresh(reason){
    const guardian = await window.MX_GUARDIAN_CONTEXT?.ready;
    if(guardian === false || (guardian && !guardian.is_primary)) return;
    try{
      const curso = await getCurso();
      if(!curso || !curso.id) return;
      const ensured = await ensurePagosPendientes(curso.id);
      const synced = {synced:0, disabled:true, source:"supabase-authoritative"};
      saveStatus("ok", {reason:reason||"manual", ensured, synced});
      try{ if(window.CURSAPP && typeof window.CURSAPP.hydrateOperationalFromSupabase === "function") await window.CURSAPP.hydrateOperationalFromSupabase("fase2a-refresh"); }catch(e){}
      return {ensured, synced};
    }catch(e){ saveStatus("error", {reason:reason||"manual", message:e.message}); throw e; }
  }

  window.CURSAPP = window.CURSAPP || {};
  window.CURSAPP_PAYMENTS_V11 = { refresh, ensurePagosPendientes, markPaid, reconcilePayments, reversePaymentReconciliation, markCampaignOptOut, syncPaidLocalPayment, syncPaidLocalPayments };
  window.CURSAPP.refreshPagosSupabase = refresh;
  window.CURSAPP.markPaymentPaidSupabase = markPaid;
  window.CURSAPP.markCampaignOptOutSupabase = markCampaignOptOut;

  let t = null;
  function schedule(reason){ clearTimeout(t); t = setTimeout(()=>refresh(reason).catch(()=>{}), 600); }
  window.addEventListener("cursapp:dataChanged", ()=>schedule("dataChanged"));
  window.addEventListener("cursapp:dataUpdated", ()=>schedule("dataUpdated"));
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", ()=>schedule("DOMContentLoaded"));
  else schedule("load");
})();


/* ============================================================
   Cursapp · Fase 2B DB Session Guard
   - Bloquea dashboards si el usuario/miembro no existe en Supabase.
   - Evita entrar con sesiones/perfiles antiguos guardados en navegador.
   - localStorage puede existir como compatibilidad visual, pero NO autoriza acceso.
   ============================================================ */
(function(){
  if(window.__CURSAPP_FASE2B_DB_SESSION_GUARD__) return;
  window.__CURSAPP_FASE2B_DB_SESSION_GUARD__ = true;

  const path = String(location.pathname || "").toLowerCase();
  const businessPage = /presidente|apoderado|tesorero/.test(path);
  if(!businessPage) return;

  const SB_CONFIG = window.CURSAPP_SUPABASE || {};
  const SB_URL = SB_CONFIG.url;
  const SB_KEY = SB_CONFIG.publishableKey;
  const SB_KEY_REAL = SB_KEY;
  const SB_KEY_OK = SB_KEY;

  function parseJSON(k){ try{ return JSON.parse(localStorage.getItem(k) || sessionStorage.getItem(k) || "null"); }catch(e){ return null; } }
  function q(v){ return encodeURIComponent(String(v == null ? "" : v)); }
  function isUuid(v){ return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v||"")); }
  function norm(v){ return String(v||"").toLowerCase().trim(); }

  async function sb(path){
    if(window.CURSAPP_SUPABASE && typeof window.CURSAPP_SUPABASE.request === "function"){
      const data = await window.CURSAPP_SUPABASE.request(path);
      return Array.isArray(data) ? data : (data ? [data] : []);
    }
    const key = SB_KEY;
    const res = await fetch(SB_URL + "/rest/v1/" + path, { headers:{ apikey:key, Authorization:"Bearer " + key, "Content-Type":"application/json" } });
    const txt = await res.text();
    let data = null; try{ data = txt ? JSON.parse(txt) : null; }catch(e){ data = txt; }
    if(!res.ok){ throw new Error((data && (data.message || data.error || data.hint)) || txt || ("HTTP " + res.status)); }
    return Array.isArray(data) ? data : (data ? [data] : []);
  }

  function clearSessionOnly(){
    const keepPrefix = [];
    const keys = [
      "cursapp_session_v1","cursapp_active_role_v1","cursapp_active_course_v1","cursapp_active_profile_v1",
      "cursapp_demo_user_v1","cursapp_login_source_v1","cursapp_selected_payment"
    ];
    try{ keys.forEach(k=>localStorage.removeItem(k)); }catch(e){}
    try{ sessionStorage.clear(); }catch(e){}
  }

  function redirectBlocked(reason){
    try{ localStorage.setItem("cursapp_db_guard_last_block_v1", JSON.stringify({reason, at:new Date().toISOString()})); }catch(e){}
    clearSessionOnly();
    location.replace("/index.html?not_registered=1");
  }

  async function validate(){
    if(window.MX_GUARDIAN_CONTEXT && await window.MX_GUARDIAN_CONTEXT.ready !== null) return;
    const s = parseJSON("cursapp_session_v1") || {};
    const email = norm(s.email || s.userEmail || (String(s.userId||"").includes("@") ? s.userId : ""));
    const userId = String(s.userId || "").trim();
    const courseKey = String(s.courseKey || localStorage.getItem("cursapp_active_course_v1") || "").trim();
    const role = norm(s.role || localStorage.getItem("cursapp_active_role_v1") || "");

    if(role === "admin" || s.isAdmin) return true;
    if(!email && !isUuid(userId)) return redirectBlocked("no-local-session-identity");

    let users = [];
    if(email) users = await sb("usuarios?email=eq." + q(email) + "&select=id,email,estado&limit=1");
    if(!users.length && isUuid(userId)) users = await sb("usuarios?id=eq." + q(userId) + "&select=id,email,estado&limit=1");
    const user = users[0];
    if(!user || !user.id) return redirectBlocked("user-not-in-supabase");

    let membersPath = "miembros_curso?usuario_id=eq." + q(user.id) + "&select=id,curso_id,rol,estado,cursos(course_key)";
    const members = await sb(membersPath);
    const valid = members.filter(m=>{
      const st = norm(m.estado || "aprobado");
      // Autorización estricta: solo una membresía aprobada y con el rol exacto
      // puede validar el acceso a un dashboard.
      if(st !== "aprobado" && st !== "approved") return false;
      if(role && norm(m.rol) !== role) return false;
      if(courseKey){
        const ck = String((m.cursos && m.cursos.course_key) || "").trim();
        if(ck && ck !== courseKey) return false;
      }
      return true;
    });
    if(!valid.length) return redirectBlocked("member-role-not-in-supabase");
    return true;
  }

  validate().catch(err=>{
    console.warn("Cursapp DB guard", err);
    redirectBlocked("guard-error:" + (err && err.message ? err.message : String(err)));
  });
})();
