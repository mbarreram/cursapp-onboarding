const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const card = require('../assets/role-context-card.js');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const students = [
  { member_id:'a',course_id:'c1',course_key:'key1',school_name:'COLEGIO LOS ROBLES',student_name:'ana muñoz',level:'7°',letter:'D',school_year:2026,is_primary:true },
  { member_id:'b',course_id:'c2',course_key:'key2',school_name:'COLEGIO DEL SUR',student_name:'Pérez, Tomás',level:'8°',letter:'B',school_year:2026,is_primary:false },
  { member_id:'c',course_id:'c3',course_key:'key3',school_name:'COLEGIO EL NORTE',student_name:'maría rojas',level:'5°',letter:'A',school_year:2027,is_primary:false }
];
test('names are normalized only for display; ambiguous unstructured order is kept',()=>{
  assert.equal(card.personName('mauricio barrera'),'Mauricio Barrera');
  assert.equal(card.studentName('Pérez, Tomás'),'Tomás Pérez');
  assert.equal(card.studentName('Pérez Tomás'),'Pérez Tomás');
  assert.equal(card.personName("Ana María de la Cruz"),"Ana María de la Cruz");
  assert.equal(card.schoolName('COLEGIO ALICANTE DEL VALLE'),'Colegio Alicante del Valle');
  assert.equal(card.courseName({course_name:'Colegio · 7°D 2026'}),'7°D 2026');
  assert.equal(card.courseName({level:'7°',letter:'d',school_year:2026}),'7°D 2026');
});
test('three schools and role contexts use only the active student',()=>{
  for (const student of students) {
    const html = card.guardianCard({...student,canSwitchStudent:true},{student:'Wrong name',school:'Wrong school',course:'Wrong course'});
    assert.ok(html.includes(card.studentName(student)));
    assert.ok(html.includes(card.schoolName(student.school_name)));
    assert.ok(html.includes(card.courseName(student)));
    assert.ok(html.includes('/alumnos.html?elegir=1'));
    assert.ok(!html.includes('Wrong'));
    for (const other of students.filter(s=>s!==student)) assert.ok(!html.includes(card.studentName(other)));
  }
  assert.equal(students[0].student_name,'ana muñoz');
});
test('directiva never substitutes a student from another course or guesses when there are multiple',()=>{
  assert.equal(card.ownStudentLabel(students,'key1','c1'),'Ana Muñoz');
  assert.equal(card.ownStudentLabel(students,'key2','c2'),'Tomás Pérez');
  assert.equal(card.ownStudentLabel(students,'key3','c3'),'María Rojas');
  assert.equal(card.ownStudentLabel(students,'unrelated','c1'),'Sin alumno asociado');
  assert.equal(card.ownStudentLabel(students,'','c1'),'Ana Muñoz');
  assert.equal(card.ownStudentLabel(students,'',''),'Sin alumno asociado');
  assert.equal(card.ownStudentLabel([...students,{...students[0],member_id:'a2',student_name:'Otra alumna'}],'key1','c1'),'2 alumnos vinculados');
  assert.equal(card.ownStudentLabel(null,'key1'),'Consultando…');
  assert.equal(card.ownStudentLabel(undefined,'key1'),'No disponible');
});
test('HTML is escaped and card never embeds financial information or modifying actions',()=>{
  const html=card.guardianCard({...students[0],student_name:'<img src=x onerror=alert(1)>',school_name:'<&>'});
  assert.doesNotMatch(html,/<img|<script|onclick=|<form/i);
  assert.match(html,/&lt;/);
  assert.doesNotMatch(html,/Cambiar alumno/);
});
test('only a verified alternative student enables the switch in principal and linked cards',()=>{
  for (const is_primary of [true,false]) {
    const active={...students[0],is_primary};
    assert.doesNotMatch(card.guardianCard(active),/Cambiar alumno|mxRoleContextChange/);
    assert.doesNotMatch(card.guardianCard({...active,canSwitchStudent:false}),/Cambiar alumno/);
    assert.match(card.guardianCard({...active,canSwitchStudent:true}),/Cambiar alumno/);
  }
  assert.doesNotMatch(card.guardianCard(null,{student:'Unverified'}),/Cambiar alumno/);
  assert.doesNotMatch(card.directivaCard({student:'Unverified'}),/Cambiar alumno/);
});
test('directiva asynchronous context is based on authenticated profile and exact authorized course',async()=>{
  const listeners = {};
  const fields=[{dataset:{courseKey:'key1',courseId:'c1'},field:{}},{dataset:{courseKey:'unrelated',courseId:''},field:{}}];
  fields.forEach(el=>el.querySelector=()=>el.field);
  const hdr={};
  const calls=[];
  const win={location:{pathname:'/presidente.html'},
    document:{addEventListener:(event,fn)=>listeners[event]=fn,querySelectorAll:sel=>sel.startsWith('header')?[hdr]:fields},
    addEventListener(){},
    CURSAPP_SUPABASE:{getCurrentUser:async()=>({id:'adult'}),request:async(resource,opts)=>{
      calls.push({resource,opts});
      return resource.startsWith('usuarios?')?[{id:'other',nombre:'Otra Persona'},{id:'adult',nombre:'ana muñoz'}]:students;
    }}
  };
  vm.runInNewContext(read('assets/role-context-card.js'),{window:win,encodeURIComponent});
  await listeners.DOMContentLoaded();
  assert.equal(hdr.textContent,'Ana Muñoz');
  assert.equal(fields[0].field.textContent,'Ana Muñoz');
  assert.equal(fields[1].field.textContent,'Sin alumno asociado');
  assert.equal(calls[0].resource,'rpc/mx_guardian_dashboard_students');
  assert.equal(calls[0].opts.cache,'no-store');
  assert.equal(calls[1].resource,'usuarios?id=eq.adult&select=id,nombre');
  assert.equal(win.MX_ROLE_CONTEXT_CARD.directivaName('Wrong name'),'Ana Muñoz');
});
test('shared component is wired into all role pages and both guardian home layouts',()=>{
  for(const page of ['apoderado.html','presidente.html','tesorero.html']){
    const html=read(page);
    assert.match(html,/role-context-card\.js\?v=/);
    assert.match(html,/role-context-card\.css\?v=/);
    assert.ok(html.indexOf('role-context-card.js') < html.indexOf('/assets/'+page.replace('.html','.js')));
  }
  assert.match(read('assets/apoderado.js'),/class="apoV2Page apoderado-home">\s*\$\{renderGuardianContextCard\(\)\}/);
  assert.match(read('assets/apoderado.js'),/class="cpHomeV5 apoderado-home">\$\{renderGuardianContextCard\(\)\}/);
  assert.match(read('assets/apoderado-desktop-native.js'),/MX_ROLE_CONTEXT_CARD\?\.guardianCard/);
  assert.match(read('assets/presidente.js'),/MX_ROLE_CONTEXT_CARD\?\.directivaCard/);
  assert.match(read('assets/tesorero.js'),/MX_ROLE_CONTEXT_CARD\?\.currentDirectivaCard/);
  assert.doesNotMatch(read('assets/presidente.js'),/\|\| enrollments\[0\]|\|\| \(enrollments \|\| \[\]\)\[0\]/);
});

test('both role menus rely on the verified guardian alternative flag',()=>{
  const unified=read('assets/profile-menu-v4.js');
  const legacy=read('assets/apoderado.js');
  for (const source of [unified,legacy]) {
    assert.match(source,/MX_GUARDIAN_CONTEXT\?\.active\(\)\?\.canSwitchStudent\s*===\s*true/);
    assert.match(source,/cursapp:guardian-students-changed/);
  }
  assert.match(unified,/r==='apoderado'&&canSwitchStudent\(\)\)html\+=studentMenuButton/);
  assert.match(legacy,/canSwitchStudent\(\) \? studentMenuItem\(\) : ""/);
});
