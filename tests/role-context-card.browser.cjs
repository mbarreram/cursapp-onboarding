/* Synthetic responsive browser checks; never connect to production or Supabase. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
(async()=>{
  const browser = await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
  try{
    for (const width of [320,375,390,430,768,1280]){
      const page=await browser.newPage({viewport:{width,height:850}});
      await page.route('**/*', route=>route.abort());
      await page.setContent('<body class="cursapp-apoderado apoderado-ui-v24 apoderado-home-v40"><header><div><div id="whoRoleTitle">Ana Muñoz</div><div id="whoCourseLine"><div class="apoHeaderRole">Apoderado vinculado</div><div class="apoHeaderCourse">Alumno · Curso · Colegio</div></div></div></header><main id="app" class="container"><div class="apoV2Page apoderado-home"></div></main><nav><button class="navItem active" data-tab="home">Inicio</button></nav></body>');
      for (const file of ['styles.css','apoderado-home-v40.css','role-context-card.css']){
        await page.addStyleTag({path:path.join(root,'assets',file)});
      }
      await page.addScriptTag({path:path.join(root,'assets','role-context-card.js')});
      await page.evaluate(()=>{
        document.querySelector('.apoV2Page').innerHTML=window.MX_ROLE_CONTEXT_CARD.guardianCard({
          student_name:'María Fernanda de la Cruz y Salinas',
          school_name:'COLEGIO ALICANTE DEL VALLE INTERNACIONAL DE PRUEBA',
          level:'7°',letter:'D',school_year:2026,is_primary:false,canSwitchStudent:true
        });
      });
      const card=page.locator('.mxRoleContextCard');
      assert.equal(await card.isVisible(),true);
      assert.equal(await card.evaluate(el => {const a=el.getBoundingClientRect(), p=el.parentElement.getBoundingClientRect(); return a.left-p.left>=15 && p.right-a.right>=15 && Math.abs((a.left-p.left)-(p.right-a.right))<2;}),true,'Card not aligned: '+width);
      assert.equal(await page.locator('.apoHeaderCourse').isHidden(),true);
      assert.equal(await page.getByRole('link',{name:'Cambiar alumno'}).getAttribute('href'),'/alumnos.html?elegir=1');
      assert.equal(await card.evaluate(el=>el.scrollWidth<=el.clientWidth &&
        [...el.querySelectorAll('strong')].every(value=>value.scrollWidth<=value.clientWidth && getComputedStyle(value).whiteSpace==='normal')),true,'Card overflow: '+width);
      // The selector disappears when the last alternative is revoked and comes back
      // if a new authorized alternative becomes available.
      await page.evaluate(()=>window.MX_ROLE_CONTEXT_CARD.refreshGuardianChange({canSwitchStudent:false}));
      assert.equal(await page.getByRole('link',{name:'Cambiar alumno'}).count(),0);
      assert.equal(await card.isVisible(),true);
      await page.evaluate(()=>window.MX_ROLE_CONTEXT_CARD.refreshGuardianChange({canSwitchStudent:true}));
      assert.equal(await page.getByRole('link',{name:'Cambiar alumno'}).count(),1);
      await page.evaluate(()=>window.MX_ROLE_CONTEXT_CARD.refreshGuardianChange({canSwitchStudent:true}));
      assert.equal(await page.getByRole('link',{name:'Cambiar alumno'}).count(),1);
      await page.evaluate(()=>{
        document.querySelector('.apoV2Page').innerHTML=window.MX_ROLE_CONTEXT_CARD.guardianCard({
          student_name:'Ana Prueba',school_name:'Colegio Prueba',level:'7°',letter:'D',school_year:2026,is_primary:true,canSwitchStudent:false
        });
      });
      assert.equal(await page.getByRole('link',{name:'Cambiar alumno'}).count(),0);
      await page.locator('[data-tab=home]').evaluate(el=>el.classList.remove('active'));
      assert.equal(await page.locator('.apoHeaderCourse').isVisible(),true);
      console.log('Chrome '+width+' px: card, long names and compact header OK');
      await page.close();
    }

    // The real role menu consumes the same verified state as the home card.
    // Exercise both phone and desktop, without using actual credentials.
    for (const width of [390,1280]) {
      const page=await browser.newPage({viewport:{width,height:844}});
      await page.route('**/*',route=>route.abort());
      await page.setContent('<body class="cursapp-apoderado"><button id="menuBtn">Menú</button></body>');
      await page.evaluate(()=>{
        window.activeGuardian=null;
        window.MX_GUARDIAN_CONTEXT={active:()=>window.activeGuardian};
      });
      await page.addScriptTag({path:path.join(root,'assets','profile-menu-v4.js')});
      const toggle=page.locator('#menuBtn');
      const menu=page.locator('#mxUnifiedRoleMenuV4');
      const students=menu.getByRole('button',{name:/Mis alumnos/});
      const roles=menu.getByRole('button',{name:/Cambiar rol/});
      await toggle.click({force:true});
      assert.equal(await students.count(),0,'Unverified context must not show a selector');
      await toggle.click({force:true});
      await page.evaluate(()=>window.activeGuardian={is_primary:true,canSwitchStudent:false,roles:['apoderado','presidente']});
      await toggle.click({force:true});
      assert.equal(await students.count(),0,'One principal student');
      assert.equal(await roles.count(),1,'Keep other authorized roles');
      assert.equal(await menu.getByRole('button',{name:/Mi perfil/}).count(),1);
      await page.evaluate(()=>{
        window.activeGuardian.canSwitchStudent=true;
        window.dispatchEvent(new Event('cursapp:guardian-students-changed'));
      });
      assert.equal(await students.count(),1,'New alternative student');
      assert.equal(await students.getAttribute('data-href'),'/alumnos.html?elegir=1');
      await page.evaluate(()=>window.dispatchEvent(new Event('cursapp:guardian-students-changed')));
      assert.equal(await students.count(),1,'Repeated event never duplicates menu items');
      await page.evaluate(()=>{
        window.activeGuardian.canSwitchStudent=false;
        window.dispatchEvent(new Event('cursapp:guardian-students-changed'));
      });
      assert.equal(await students.count(),0,'Revocation of last alternative');
      assert.equal(await roles.count(),1);
      await toggle.click({force:true});
      await page.evaluate(()=>window.activeGuardian={is_primary:false,canSwitchStudent:false,roles:['apoderado']});
      await toggle.click({force:true});
      assert.equal(await students.count(),0,'One linked student');
      await toggle.click({force:true});
      await page.evaluate(()=>window.activeGuardian.canSwitchStudent=true);
      await toggle.click({force:true});
      assert.equal(await students.count(),1,'Multiple students on opening menu');
      await toggle.click({force:true});
      await page.evaluate(()=>document.body.className='cursapp-presidente');
      await toggle.click({force:true});
      assert.equal(await students.count(),0);
      assert.equal(await menu.getByRole('button',{name:/Apoderados vinculados/}).count(),1,'President can still administer links');
      await page.close();
      console.log('Chrome '+width+' px: guardian menu, revocation and president entry OK');
    }

    // Exercise the actual alumnos.html markup and production routing script, with deferred
    // auth/list responses. No live accounts, external requests, or real invitations.
    const rawHtml=fs.readFileSync(path.join(root,'alumnos.html'),'utf8');
    const fixtureHtml=rawHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,'');
    const student={member_id:'synthetic-id',student_name:'Ana Prueba',school_name:'Colegio Prueba',course_name:'7°D 2026',is_primary:true};
    async function setup(search=''){
      const page=await browser.newPage({viewport:{width:390,height:844}});
      await page.route('**/*', route=>{
        if(new URL(route.request().url()).pathname==='/alumnos.html') return route.fulfill({contentType:'text/html',body:fixtureHtml});
        return route.abort();
      });
      await page.goto('https://guardian-fixture.invalid/alumnos.html'+search);
      // The global stylesheet imports remote fonts; the isolated selector needs only its own CSS.
      await page.addStyleTag({path:path.join(root,'assets','guardian-links.css')});
      assert.equal(await page.locator('#guardian-title').isHidden(),true,'No heading at first paint');
      assert.match(await page.locator('#guardian-status').innerText(),/Cargando/);
      await page.evaluate(()=>{
        const auth=new Promise(resolve=>window.resolveAuth=resolve);
        const list=new Promise((resolve,reject)=>{window.resolveStudents=resolve;window.rejectStudents=reject;});
        const preview=new Promise(resolve=>window.resolvePreview=resolve);
        window.CURSAPP_SUPABASE={publishableKey:'fixture',getCurrentUser:()=>auth};
        window.MX_GUARDIAN_CONTEXT={list:()=>list,open:id=>{window.openedStudent=id;}};
        window.MX_INVITATION_AUTH={save:()=>false,read:()=> 'fixture',preview:()=>preview};
        window.MX_GUARDIAN_INVITATION_FORM=()=>({render:target=>{target.textContent='Vista de invitación';}});
      });
      await page.addScriptTag({path:path.join(root,'assets','guardian-links.js')});
      assert.equal(await page.locator('#guardian-title').isHidden(),true,'Heading while checking session');
      await page.evaluate(()=>window.resolveAuth({id:'synthetic-user',email:'test@example.test'}));
      // Let the auth continuation start the student/preview request.
      await page.evaluate(()=>Promise.resolve());
      assert.equal(await page.locator('#guardian-title').isHidden(),true,'Heading while checking students');
      assert.match(await page.locator('#guardian-status').innerText(),/Cargando/);
      assert.equal(await page.locator('#guardian-main').getAttribute('aria-busy'),'true');
      return page;
    }
    let page=await setup();
    await page.evaluate(row=>window.resolveStudents([row]),student);
    await page.waitForFunction(()=>window.openedStudent==='synthetic-id');
    assert.equal(await page.locator('#guardian-title').isHidden(),true,'One student: never flash selector');
    assert.match(await page.locator('#guardian-status').innerText(),/Cargando/);
    await page.close();

    page=await setup('?elegir=1');
    await page.evaluate(row=>window.resolveStudents([row]),student);
    await page.getByRole('heading',{name:'Mis alumnos'}).waitFor();
    await page.getByRole('link',{name:'Abrir panel de Ana Prueba'}).waitFor();
    assert.equal(await page.locator('#guardian-status').isHidden(),true);
    assert.equal(await page.locator('#guardian-main').getAttribute('aria-busy'),'false');
    await page.close();

    page=await setup();
    await page.evaluate(row=>window.resolveStudents([row,{...row,member_id:'synthetic-id-2',student_name:'Otro Alumno',school_name:'Otro Colegio',is_primary:false}]),student);
    await page.getByRole('heading',{name:'Mis alumnos'}).waitFor();
    assert.equal(await page.locator('.guardian-student-card').count(),2);
    assert.equal(await page.locator('#guardian-status').isHidden(),true);
    await page.close();

    page=await setup();
    await page.evaluate(()=>window.resolveStudents([]));
    await page.getByText('Aún no tienes alumnos asociados.').waitFor();
    assert.equal(await page.locator('#guardian-status').isHidden(),true);
    await page.close();

    page=await setup();
    await page.evaluate(()=>window.rejectStudents(new Error('network failure')));
    await page.getByText('No pudimos completar la solicitud. Intenta nuevamente.').waitFor();
    assert.equal(await page.locator('#guardian-main').getAttribute('aria-busy'),'false');
    await page.close();

    page=await setup('?invitacion=1');
    await page.evaluate(()=>window.resolvePreview({student_name:'Ana Prueba'}));
    await page.getByRole('heading',{name:'Invitación de apoderado'}).waitFor();
    assert.equal(await page.locator('#guardian-status').isHidden(),true);
    assert.equal(await page.getByText('Vista de invitación').isVisible(),true);
    await page.close();
    console.log('Guardian entry checks: one student, explicit selector, multiple, empty, error and invitation OK');

  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
