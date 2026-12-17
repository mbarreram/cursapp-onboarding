const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname,'../assets/guardian-context.js'),'utf8');

async function open({ isPrimary = true, accountRows = [{id:'adult',nombre:'Nombre Registrado'}],
  metadata = {full_name:'Nombre Google'}, nameFailure = false, studentsAllowed = true } = {}) {
  const storage = new Map();
  const classes = new Set();
  const student = {member_id:'student',course_key:'course-key',course_id:'course-id',
    student_name:'Alumno Sintético',school_name:'Colegio Prueba',course_name:'7°D 2026',
    level:'7°',letter:'D',school_year:2026,is_primary:isPrimary};
  const requests = [];
  let redirect;
  const location = {pathname:'/apoderado.html',search:'?alumno=student',replace: value => {redirect=value}};
  const api = {getCurrentUser: async () => ({id:'adult',email:'synthetic@example.test',user_metadata:metadata}),
    async request(resource,options) {
      requests.push({resource,options});
      if(resource==='rpc/mx_guardian_dashboard_students') return studentsAllowed?[student]:[];
      if(resource.startsWith('miembros_curso?')) return [{rol:'tesorero'}];
      if(resource==='usuarios?id=eq.adult&select=id,nombre') {
        if(nameFailure) throw Error('Unavailable');
        return accountRows;
      }
      throw Error('unknown resource '+resource);
    }
  };
  const window = {CURSAPP_SUPABASE:api};
  const document = {body:{classList:{add: v=>classes.add(v),toggle:(v,yes)=>yes?classes.add(v):classes.delete(v)}},
    addEventListener(){},querySelector(){return {replaceChildren(){}}}};
  vm.runInNewContext(source,{window,document,location,URLSearchParams,encodeURIComponent,Promise,Set,
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
    addEventListener(){}});
  const active = await window.MX_GUARDIAN_CONTEXT.ready;
  return {active,storage,classes,requests,redirect};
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
