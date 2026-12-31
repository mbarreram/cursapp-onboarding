const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname,'../assets/guardian-context.js'),'utf8');

async function open({ isPrimary = true, accountRows = [{id:'adult',nombre:'Nombre Registrado'}],
  metadata = {full_name:'Nombre Google'}, nameFailure = false, studentsAllowed = true, otherStudents = [] } = {}) {
  const storage = new Map();
  const classes = new Set();
  const student = {member_id:'student',course_key:'course-key',course_id:'course-id',
    student_name:'Alumno Sintético',school_name:'Colegio Prueba',course_name:'7°D 2026',
    level:'7°',letter:'D',school_year:2026,is_primary:isPrimary};
  let studentRows=studentsAllowed?[student,...otherStudents]:[];
  const requests = [];
  const listeners = {};
  const refreshes = [];
  const changeEvents = [];
  let redirect;
  const location = {pathname:'/apoderado.html',search:'?alumno=student',replace: value => {redirect=value}};
  const api = {getCurrentUser: async () => ({id:'adult',email:'synthetic@example.test',user_metadata:metadata}),
    async request(resource,options) {
      requests.push({resource,options});
      if(resource==='rpc/mx_guardian_dashboard_students') return studentRows;
      if(resource.startsWith('miembros_curso?')) return [{rol:'tesorero'}];
      if(resource==='usuarios?id=eq.adult&select=id,nombre') {
        if(nameFailure) throw Error('Unavailable');
        return accountRows;
      }
      throw Error('unknown resource '+resource);
    }
  };
  const window = {CURSAPP_SUPABASE:api,dispatchEvent:event=>changeEvents.push(event.type),MX_ROLE_CONTEXT_CARD:{refreshGuardianChange:active=>refreshes.push(active.canSwitchStudent)}};
  const document = {body:{classList:{add: v=>classes.add(v),toggle:(v,yes)=>yes?classes.add(v):classes.delete(v)}},
    addEventListener:(event,fn)=>listeners[event]=fn,querySelector(){return {replaceChildren(){}}}};
  vm.runInNewContext(source,{window,document,location,URLSearchParams,encodeURIComponent,Promise,Set,Event,
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
    addEventListener(){}});
  const active = await window.MX_GUARDIAN_CONTEXT.ready;
  return {active,storage,classes,requests,redirect,refreshes,changeEvents,
    async changeStudents(rows){
      studentRows=rows;
      listeners.visibilitychange();
      await new Promise(setImmediate);
      return {redirect,active:window.MX_GUARDIAN_CONTEXT.active()};
    }};
}
test('primary and linked guardian use the same account-name source',async()=>{
  for(const isPrimary of [true,false]){
    const {active,storage,classes,requests}=await open({isPrimary});
    assert.equal(active.profile.apoderado.name,'Nombre Registrado');
    assert.equal(active.profile.apoderado.alumno,'Alumno Sintético');
    assert.equal(active.profile.course.schoolName,'Colegio Prueba');
    assert.equal(JSON.parse(storage.get('cursapp_session_v1')).name,'Nombre Registrado');
    assert.equal(classes.has('guardian-context-dashboard'),true);
    assert.equal(classes.has('guardian-linked-dashboard'),!isPrimary);
    assert.equal(requests.find(r=>r.resource.startsWith('usuarios?')).options.cache,'no-store');
  }
});
test('another account row cannot become this guardian’s display name',async()=>{
  const {active}=await open({accountRows:[{id:'another-user',nombre:'Wrong User'}]});
  assert.equal(active.profile.apoderado.name,'Nombre Google');
});
test('missing profile uses display metadata, not another student or email',async()=>{
  assert.equal((await open({nameFailure:true})).active.profile.apoderado.name,'Nombre Google');
  assert.equal((await open({accountRows:[],metadata:{full_name:'synthetic@example.test'}})).active.profile.apoderado.name,'Apoderado');
});
test('unauthorized student cannot load an account header or profile',async()=>{
  const r=await open({studentsAllowed:false});
  assert.equal(r.active,false);
  assert.equal(r.redirect,'/alumnos.html?elegir=1');
  assert.equal(r.requests.some(x=>x.resource.startsWith('usuarios?')),false);
});

test('one authorized student never offers a change, regardless of principal or linked role',async()=>{
  for(const isPrimary of [true,false]){
    const {active}=await open({isPrimary});
    assert.equal(active.canSwitchStudent,false);
  }
  assert.equal((await open({otherStudents:[{member_id:'student',course_key:'course-key'}]})).active.canSwitchStudent,false);
});
test('alternative authorized students across schools enable change and revocation updates the current card',async()=>{
  const other={member_id:'second',course_key:'other-school',is_primary:false};
  const third={member_id:'third',course_key:'third-school',is_primary:true};
  const r=await open({otherStudents:[other,third]});
  assert.equal(r.active.canSwitchStudent,true);
  const selected={member_id:r.active.member_id,course_key:r.active.course_key,is_primary:r.active.is_primary};
  await r.changeStudents([selected,third]);
  assert.equal(r.active.canSwitchStudent,true);
  await r.changeStudents([selected]);
  assert.equal(r.active.canSwitchStudent,false);
  await r.changeStudents([selected,other]);
  assert.equal(r.active.canSwitchStudent,true);
  assert.deepEqual(r.refreshes,[true,false,true]);
  assert.deepEqual(r.changeEvents,['cursapp:guardian-students-changed','cursapp:guardian-students-changed']);
  const denied=await r.changeStudents([other]);
  assert.equal(denied.redirect,'/alumnos.html?elegir=1');
});
