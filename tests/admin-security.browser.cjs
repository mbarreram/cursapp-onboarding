// UI flow only: every HTTP request is intercepted, Auth and email are simulated.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const origin='https://admin-security-fixture.invalid';
const fixture=`
window.CURSAPP_SUPABASE={url:'https://fixture.invalid',publishableKey:'fake',sdkStorageKey:'fixture-sdk',authSessionKey:'fixture-legacy'};
window.testEvents=[];
let user=null,verified=false,claimed=false,codeSent=false,rescue=false,role='none',needsRecovery=false,active=true,transitionCompleted=false;
const ok=data=>({data,error:null}),err=message=>({data:null,error:{message}});
window.supabase={createClient(){return {
 auth:{
  getSession:async()=>ok({session:user?{}:null}),
  getUser:async()=>ok({user}),
  signUp:async({email,password})=>{user={id:'owner',email};window.testEvents.push('signup');return ok({session:{}});},
  signInWithPassword:async({email,password})=>{user={id:'owner',email};verified=false;window.testEvents.push('signin');return ok({session:{}});},
  signOut:async()=>{user=null;verified=false;return ok({});},
  resetPasswordForEmail:async()=>ok({}),
  updateUser:async()=>{if(!verified)return err('OTP requerido');needsRecovery=true;verified=false;rescue=false;return ok({});},
  mfa:{enroll:async()=>ok({id:'pinned-phone'}),challenge:async()=>ok({id:'challenge'}),verify:async({code})=>{if(code!=='123456')return err('Código SMS incorrecto');verified=true;return ok({});}}
 },
 rpc:async(name,args)=>{
  switch(name){
   case 'mx_admin_claim': claimed=true;return ok({role:'super_admin',phone:'+56911111111',recovery_email:'rescue@example.invalid',factor_id:'pinned-phone'});
   case 'mx_admin_status': return ok({role,authorized:role==='super_admin'&&verified&&!needsRecovery,phone:'+56911111111',factor_id:'pinned-phone',needs_recovery:needsRecovery,transition_completed:transitionCompleted});
   case 'mx_admin_verify_recovery':if(codeSent&&args.p_code==='a'.repeat(64)){rescue=true;return ok(true)}return ok(false);
   case 'mx_admin_activate':if(!verified||!rescue||!claimed)return err('No autorizado');role='super_admin';window.testEvents.push('activation');return ok({active:true});
   case 'mx_admin_rebind_password':if(!verified||!rescue)return err('Falta verificación');needsRecovery=false;window.testEvents.push('rebind');return ok(true);
   case 'mx_admin_cutover':if(!verified)return err('OTP requerido');transitionCompleted=true;window.testEvents.push('cutover');return ok(true);
   case 'mx_admin_list_delegates':return ok([{user_id:'support',email:'support@example.invalid',role:'soporte',active}]);
   case 'mx_admin_revoke_delegate':active=false;window.testEvents.push('revoke');return ok(true);
   default:return err('RPC desconocida');
  }
 },
 functions:{invoke:async(name,{body})=>{if(body.action==='recovery'){codeSent=true;window.testEvents.push('rescue-mail');return ok({ok:true})}if(body.action==='delegate'&&verified){window.testEvents.push('delegate');return ok({ok:true})}return err('No autorizado')}}
}}};
`;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,...(!process.env.CHROME_BIN?{channel:'chrome'}:{}),args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const failures=[];
  page.on('pageerror',e=>failures.push(e.message));page.on('dialog',d=>d.accept());
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());
   if(u.hostname==='cdn.jsdelivr.net')return route.fulfill({contentType:'text/javascript',body:'/* SDK simulated */'});
   if(u.origin!==origin)return route.abort();
   if(u.pathname==='/assets/supabase-config.js')return route.fulfill({contentType:'text/javascript',body:fixture});
   const file=path.resolve(root,'.'+u.pathname);
   if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
   const mime={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.svg':'image/svg+xml'};
   return route.fulfill({contentType:mime[path.extname(file)]||'application/octet-stream',path:file});
  });
  const heading=async name=>page.getByRole('heading',{name,exact:true}).waitFor();
  const fill=async(name,value)=>page.getByLabel(name,{exact:true}).fill(value);
  const click=async name=>page.getByRole('button',{name,exact:true}).click();
  await page.goto(origin+'/admin-console/acceso.html#invite='+'b'.repeat(64));
  await heading('Iniciar sesión');
  assert(!page.url().includes('#invite='));
  await click('Crear cuenta');await heading('Crear cuenta administrativa');
  await fill('Correo de acceso','owner@example.invalid');await fill('Nueva contraseña (mínimo 12 caracteres)','Synthetic!pass12');await fill('Repetir contraseña','Synthetic!wrong12');await click('Crear cuenta');
  await page.getByText('Las contraseñas deben coincidir',{exact:false}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.testEvents),[]);
  await fill('Repetir contraseña','Synthetic!pass12');await click('Crear cuenta');
  await heading('Verifica tu teléfono');await click('Enviar código SMS');await heading('Código de seguridad');
  await fill('Código SMS','999999');await click('Verificar');await page.getByText('Código SMS incorrecto',{exact:true}).waitFor();
  await fill('Código SMS','123456');await click('Verificar');await heading('Verifica el correo de rescate');
  await click('Enviar código al correo de rescate');await fill('Código de rescate','a'.repeat(64));await click('Confirmar correo y activar');
  await heading('Seguridad y accesos');
  assert(await page.getByRole('link',{name:'Abrir consola administrativa'}).isVisible());
  await click('Finalizar transición de seguridad');await page.getByText('Transición finalizada.',{exact:true}).waitFor();
  await fill('Correo de acceso','ops@example.invalid');await fill('Correo de rescate distinto al principal','ops-rescue@example.invalid');await page.getByLabel('Celular autorizado',{exact:false}).fill('+56922222222');
  await click('Enviar invitación');await page.getByText('Invitación enviada.',{exact:true}).waitFor();
  await click('Revocar');await page.getByText('Permiso revocado.',{exact:true}).waitFor();
  await click('Cambiar contraseña');await heading('Cambiar contraseña');
  await fill('Contraseña actual','Synthetic!pass12');await click('Continuar');await heading('Verifica tu teléfono');
  await click('Enviar código SMS');await fill('Código SMS','123456');await click('Verificar');await heading('Nueva contraseña');
  await fill('Nueva contraseña (mínimo 12 caracteres)','Synthetic!new123');await fill('Repetir contraseña','Synthetic!new123');await click('Actualizar contraseña');
  await heading('Verifica tu teléfono');await click('Enviar código SMS');await fill('Código SMS','123456');await click('Verificar');
  await heading('Verifica el correo de rescate');await click('Enviar código al correo de rescate');await fill('Código de rescate','a'.repeat(64));await click('Confirmar correo y activar');
  await heading('Seguridad y accesos');
  assert.deepEqual(await page.evaluate(()=>window.testEvents),['signup','rescue-mail','activation','cutover','delegate','revoke','signin','rescue-mail','rebind']);
  for(const width of [320,390,768,1280]){await page.setViewportSize({width,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow '+width);}
  assert.deepEqual(failures,[]);
  console.log('PASS: mobile registration, mismatched passwords, bad OTP, rescue, delegation, revocation, password change, responsive layout (mocked Auth).');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
