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
let user=null,verified=false,claimed=false,codeSent=false,rescue=false,role='none',needsRecovery=false,active=true,transitionCompleted=false,enrolled=false,pending=false,ready=false,started=null,pinned='pinned-totp';
window.simulateLostDevice=()=>{verified=false;enrolled=false;rescue=false;codeSent=false;};
window.simulateOperator=()=>{pending=true;ready=true;started=new Date(Date.now()-1000).toISOString();};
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
  mfa:{listFactors:async()=>ok({totp:enrolled?[{id:pinned,friendly_name:'MiCursoX Admin',created_at:new Date().toISOString()}]:[]}),enroll:async({factorType})=>{if(factorType!=='totp')return err('Tipo incorrecto');window.testEvents.push('enroll-totp');if(pending)pinned='replacement-totp';return ok({id:pinned,totp:{qr_code:'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E',secret:'SYNTHETICBASE32'}})},challenge:async({factorId,channel})=>factorId===pinned&&!channel?ok({id:'challenge'}):err('Factor incorrecto'),verify:async({code})=>{if(code!=='123456')return err('Código del autenticador incorrecto');verified=true;enrolled=true;return ok({});}}
 },
 rpc:async(name,args)=>{
  switch(name){
   case 'mx_admin_claim': claimed=true;return ok({role:'super_admin',recovery_email:'rescue@example.invalid'});
   case 'mx_admin_status': return ok({role,authorized:role==='super_admin'&&verified&&!needsRecovery&&!pending,factor_id:pinned,factor_available:enrolled&&!pending,needs_recovery:needsRecovery,factor_recovery_pending:pending,factor_recovery_ready:ready,factor_recovery_started_at:started,transition_completed:transitionCompleted});
   case 'mx_admin_verify_recovery':if(codeSent&&args.p_code==='a'.repeat(64)){rescue=true;return ok(true)}return ok(false);
   case 'mx_admin_activate':if(!verified||!rescue||!claimed)return err('No autorizado');role='super_admin';window.testEvents.push('activation');return ok({active:true});
   case 'mx_admin_rebind_password':if(!verified||!rescue)return err('Falta verificación');needsRecovery=false;window.testEvents.push('rebind');return ok(true);
   case 'mx_admin_complete_factor_recovery':if(!verified||!rescue||!ready)return err('No autorizado');pending=false;ready=false;window.testEvents.push('rotate');return ok(true);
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
  await heading('Verifica tu autenticador');await click('Configurar autenticador');await heading('Configura tu autenticador');
  assert(await page.getByRole('img',{name:'Código QR de configuración del autenticador'}).isVisible());
  await page.getByText('¿Estás usando el mismo teléfono? Ingresa la clave manualmente.',{exact:true}).click();
  assert(await page.getByText('SYNTHETICBASE32',{exact:true}).isVisible());
  await fill('Código del autenticador','999999');await click('Verificar');await page.getByText('Código del autenticador incorrecto',{exact:true}).waitFor();
  await fill('Código del autenticador','123456');await click('Verificar');await heading('Verifica el correo de rescate');
  await click('Enviar código al correo de rescate');await fill('Código de rescate','a'.repeat(64));await click('Confirmar correo y activar');
  await heading('Seguridad y accesos');
  assert(await page.getByRole('link',{name:'Abrir consola administrativa'}).isVisible());
  await click('Finalizar transición de seguridad');await page.getByText('Transición finalizada.',{exact:true}).waitFor();
  await fill('Correo de acceso','ops@example.invalid');await fill('Correo de rescate distinto al principal','ops-rescue@example.invalid');
  await click('Enviar invitación');await page.getByText('Invitación enviada.',{exact:true}).waitFor();
  await click('Revocar');await page.getByText('Permiso revocado.',{exact:true}).waitFor();
  await click('Cambiar contraseña');await heading('Cambiar contraseña');
  await fill('Contraseña actual','Synthetic!pass12');await click('Continuar');await heading('Código de seguridad');
  await fill('Código del autenticador','123456');await click('Verificar');await heading('Nueva contraseña');
  await fill('Nueva contraseña (mínimo 12 caracteres)','Synthetic!new123');await fill('Repetir contraseña','Synthetic!new123');await click('Actualizar contraseña');
  await heading('Código de seguridad');await fill('Código del autenticador','123456');await click('Verificar');
  await heading('Verifica el correo de rescate');await click('Enviar código al correo de rescate');await fill('Código de rescate','a'.repeat(64));await click('Confirmar correo y activar');
  await heading('Seguridad y accesos');
  assert.deepEqual(await page.evaluate(()=>window.testEvents),['signup','enroll-totp','rescue-mail','activation','cutover','delegate','revoke','signin','rescue-mail','rebind']);
  await page.evaluate(()=>window.simulateLostDevice());
  await click('Cambiar contraseña');await heading('Cambiar contraseña');
  await fill('Contraseña actual','Synthetic!new123');await click('Continuar');
  await heading('Autenticador no disponible');await click('Consultar recuperación');await heading('Recuperar autenticador');
  assert.equal(await page.getByRole('button',{name:'Configurar nuevo autenticador'}).count(),0);
  await page.evaluate(()=>window.simulateOperator());await click('Consultar estado');await heading('Configura un nuevo autenticador');
  await click('Configurar nuevo autenticador');await heading('Configura tu autenticador');
  await fill('Código del autenticador','123456');await click('Verificar');await heading('Verifica el correo de rescate');
  await click('Enviar código al correo de rescate');await fill('Código de rescate','a'.repeat(64));await click('Confirmar correo y activar');
  await heading('Seguridad y accesos');
  assert.deepEqual((await page.evaluate(()=>window.testEvents)).slice(-4),['signin','enroll-totp','rescue-mail','rotate']);
  for(const width of [320,390,768,1280]){await page.setViewportSize({width,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow '+width);}
  assert.deepEqual(failures,[]);
  console.log('PASS: mobile registration, mismatched passwords, bad OTP, rescue, delegation, revocation, password change, responsive layout (mocked Auth).');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
