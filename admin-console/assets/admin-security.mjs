const $ = id => document.getElementById(id);
const panel=$('panel'), content=$('content'), notice=$('notice');
const config=window.CURSAPP_SUPABASE;
const inviteValue=new URLSearchParams(location.hash.slice(1)).get('invite');
let invitation=/^[0-9a-f]{64}$/.test(inviteValue||'')?inviteValue:null;
if (invitation) history.replaceState(null,'',location.pathname+location.search);
const resetMode=new URLSearchParams(location.search).get('mode')==='recover';
let client, account, context, factor, recoveryVerified=false, busy=false;
const roles={super_admin:'Súper Administrador',legacy_admin:'Administrador anterior',operaciones:'Subadministrador · Operaciones',finanzas:'Finanzas',soporte:'Soporte',agente:'Agente'};
function e(tag,text,cls){const x=document.createElement(tag);if(text)x.textContent=text;if(cls)x.className=cls;return x;}
function view(title,desc){$('title').textContent=title;$('description').textContent=desc;content.replaceChildren();notice.hidden=true;panel.setAttribute('aria-busy','false');}
function message(text,error=false){notice.textContent=text;notice.dataset.error=String(error);notice.hidden=false;}
function locked(fn){return async event=>{event?.preventDefault();if(busy)return;busy=true;panel.setAttribute('aria-busy','true');for(const b of content.querySelectorAll('button'))b.disabled=true;try{await fn();}catch(err){message(err?.message||'No se pudo completar la operación.',true);}finally{busy=false;panel.setAttribute('aria-busy','false');for(const b of content.querySelectorAll('button'))b.disabled=false;}};}
function button(text,fn,cls=''){const b=e('button',text,cls);b.type='button';b.addEventListener('click',locked(fn));return b;}
function actions(...children){const a=e('div',null,'actions');a.append(...children);content.append(a);}
function link(text,href){const a=e('a',text,'button secondary');a.href=href;return a;}
function form(fields,label,fn){const f=e('form');const inputs={};for(const field of fields){const l=e('label',field.label);let x;if(field.options){x=e('select');for(const [value,name] of field.options){const o=e('option',name);o.value=value;x.append(o);}}else{x=e('input');x.type=field.type||'text';if(field.autocomplete)x.autocomplete=field.autocomplete;if(field.inputmode)x.inputMode=field.inputmode;if(field.pattern)x.pattern=field.pattern;if(field.minlength)x.minLength=field.minlength;if(field.maxlength)x.maxLength=field.maxlength;if(field.value)x.value=field.value;if(field.readonly)x.readOnly=true;}x.required=field.required!==false;x.name=field.name;inputs[field.name]=x;l.append(x);f.append(l);}
 const b=e('button',label);b.type='submit';f.append(b);f.addEventListener('submit',locked(async()=>{const data=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value]));await fn(data,inputs);}));content.append(f);return inputs;}
const email=(name='email',label='Correo de acceso')=>({name,label,type:'email',autocomplete:'email',maxlength:254});
const password=(name='password',label='Contraseña',isNew=false)=>({name,label,type:'password',autocomplete:isNew?'new-password':'current-password',minlength:isNew?12:undefined,maxlength:128});
const newPasswords=[password('password','Nueva contraseña (mínimo 12 caracteres)',true),password('repeat','Repetir contraseña',true)];
function validatePasswords(d){if(d.password.length<12||d.password!==d.repeat)throw Error('Las contraseñas deben coincidir y tener al menos 12 caracteres.');}
async function unwrap(p){const r=await p;if(r.error)throw Error(r.error.message||'No se pudo completar la solicitud.');return r.data;}
async function rpc(name,args={}){return unwrap(client.rpc('mx_admin_'+name,args));}
async function mail(body){const result=await unwrap(client.functions.invoke('admin-security',{body}));if(!result?.ok)throw Error('No se pudo confirmar el envío. Reintenta más tarde.');return result;}
function clearLegacy(){try{localStorage.removeItem(config.authSessionKey);localStorage.removeItem('cursapp_session_v1');}catch(_){}}
async function signout(){await client.auth.signOut({scope:'local'});clearLegacy();account=null;context=null;factor=null;recoveryVerified=false;login();}
function login(create=false){
 view(create?'Crear cuenta administrativa':'Iniciar sesión',invitation?'Invitación privada. Ingresa el correo exacto al que fue enviada.':'Usa tu cuenta administrativa. El acceso se verificará en dos pasos.');
 form([email(),...(create?newPasswords:[password()])],create?'Crear cuenta':'Continuar',async d=>{
   if(create){validatePasswords(d);const r=await unwrap(client.auth.signUp({email:d.email.trim(),password:d.password,options:{emailRedirectTo:location.origin+location.pathname}}));if(!r.session){view('Confirma tu correo','Revisa el mensaje de confirmación y luego abre nuevamente el enlace original de invitación.');actions(button('Volver a iniciar sesión',()=>login(),'secondary'));return;}}
   else await unwrap(client.auth.signInWithPassword({email:d.email.trim(),password:d.password}));
   clearLegacy();await start();
 });
 actions(...(invitation?[button(create?'Ya tengo cuenta':'Crear cuenta',()=>login(!create),'secondary')]:[]),button('Olvidé mi contraseña',forgot,'link'));
}
function forgot(){view('Recuperar contraseña','Enviaremos las instrucciones al correo de acceso. Tus permisos permanecerán bloqueados hasta verificar el autenticador y el correo de rescate.');form([email()],'Enviar instrucciones',async d=>{await unwrap(client.auth.resetPasswordForEmail(d.email.trim(),{redirectTo:location.origin+location.pathname+'?mode=recover'}));message('Si la cuenta puede recuperarse, recibirás las instrucciones por correo.');});actions(button('Volver',()=>login(),'secondary'));}
async function start(){
 account=(await unwrap(client.auth.getUser())).user;clearLegacy();
 if(!account){login();return;}
 if(invitation){
   context=await rpc('claim',{p_token:invitation});
   recoveryVerified=false;await otp('invite');return;
 }
 context=await rpc('status');
 if(context.role==='legacy_admin'){view('Administrador actual','El acceso anterior permanece disponible durante la transición.');actions(link('Abrir consola','/admin-console/admin.html'),button('Cerrar sesión',signout,'secondary'));return;}
 if(context.role==='none'){view('Sin acceso administrativo','Esta cuenta no tiene permisos activos. Si tienes una invitación, abre su enlace original.');actions(button('Cambiar cuenta',signout,'secondary'));return;}
 if(context.factor_recovery_pending){await deviceRecovery();return;}
 if(resetMode){await otp('reset');return;}
 if(context.authorized){await dashboard();return;}
 await otp('login');
}
async function otp(next){
 if(invitation && next==='invite'){
   view('Verifica tu autenticador','Configura Google Authenticator u otra aplicación compatible para proteger tu cuenta.');
   const factors=(await unwrap(client.auth.mfa.listFactors())).totp||[];
   if(factors.length){
     const options=factors.map(f=>[f.id,f.friendly_name||'Autenticador configurado']);
     form([{name:'factor',label:'Autenticador',options}],'Usar autenticador',d=>{factor=d.factor;otpCode(next);});
   }else{
     actions(button('Configurar autenticador',async()=>{
       const enrollment=await unwrap(client.auth.mfa.enroll({factorType:'totp',friendlyName:'MiCursoX Admin'}));
       factor=enrollment.id;otpCode(next,enrollment.totp);
     }));
   }
   actions(button('Cambiar cuenta',signout,'secondary'));return;
 }
 if(context.factor_recovery_pending){await deviceRecovery();return;}
 if(!context.factor_id||context.factor_available===false){
   view('Autenticador no disponible','No puedes sustituir el autenticador autorizado desde esta sesión. Contacta al operador de MiCursoX para verificar tu identidad y recuperar el acceso.');
   actions(button('Consultar recuperación',async()=>{context=await rpc('status');await deviceRecovery();}),button('Cerrar sesión',signout,'secondary'));return;
 }
 factor=context.factor_id;
 otpCode(next);
}
async function deviceRecovery(){
 if(!context.factor_recovery_ready){
   view('Recuperar autenticador','La recuperación requiere autorización del operador de MiCursoX. Nunca compartas contraseñas ni códigos. Si ya fue autorizada, espera hasta que se desactive el dispositivo anterior.');
   actions(button('Consultar estado',async()=>{context=await rpc('status');if(context.authorized)await dashboard();else await deviceRecovery();}),button('Cerrar sesión',signout,'secondary'));return;
 }
 view('Configura un nuevo autenticador','Tu recuperación fue autorizada temporalmente. Configura el nuevo dispositivo y verifica el correo de rescate. No tendrás permisos hasta finalizar ambos pasos.');
 const started=Date.parse(context.factor_recovery_started_at);
 const factors=((await unwrap(client.auth.mfa.listFactors())).totp||[]).filter(f=>Date.parse(f.created_at)>=started);
 if(factors.length){
   form([{name:'factor',label:'Nuevo autenticador',options:factors.map(f=>[f.id,f.friendly_name||'Nuevo autenticador'])}],'Usar nuevo autenticador',d=>{factor=d.factor;otpCode('rotate');});
 }else{
   actions(button('Configurar nuevo autenticador',async()=>{
     const enrollment=await unwrap(client.auth.mfa.enroll({factorType:'totp',friendlyName:'MiCursoX Admin · '+new Date().toISOString().slice(0,10)}));
     factor=enrollment.id;otpCode('rotate',enrollment.totp);
   }));
 }
 actions(button('Cerrar sesión',signout,'secondary'));
}
function otpCode(next,enrollment=null){
 view(enrollment?'Configura tu autenticador':'Código de seguridad',enrollment?
   'Abre Google Authenticator, agrega una cuenta con el código QR o con la clave de configuración y luego ingresa el código de seis dígitos.':
   'Ingresa el código de seis dígitos que aparece en tu autenticador de MiCursoX.');
 if(enrollment){
   // Do not put the shared secret into storage, logs, analytics, or external QR services.
   const qr=e('img');qr.className='totp-qr';qr.alt='Código QR de configuración del autenticador';qr.referrerPolicy='no-referrer';
   if(typeof enrollment.qr_code==='string'&&enrollment.qr_code.startsWith('data:image/svg+xml'))qr.src=enrollment.qr_code;
   else if(typeof enrollment.qr_code==='string'&&enrollment.qr_code.trimStart().startsWith('<svg'))qr.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(enrollment.qr_code);
   if(qr.getAttribute('src'))content.append(qr);
   const details=e('details');details.append(e('summary','¿Estás usando el mismo teléfono? Ingresa la clave manualmente.'));
   const secret=e('code',enrollment.secret,'totp-secret');details.append(e('p','En tu aplicación elige ingresar una clave de configuración (basada en tiempo). No la compartas con nadie.'),secret);content.append(details);
 }
 form([{name:'otp',label:'Código del autenticador',autocomplete:'one-time-code',inputmode:'numeric',pattern:'[0-9]{6}',maxlength:6}],'Verificar',async d=>{
   const challenge=(await unwrap(client.auth.mfa.challenge({factorId:factor}))).id;
   await unwrap(client.auth.mfa.verify({factorId:factor,challengeId:challenge,code:d.otp}));clearLegacy();
   if(next==='invite'){recoveryPage('invite');return;}
   if(next==='rotate'){recoveryPage('rotate');return;}
   if(next==='change'||next==='reset'){changePassword();return;}
   if(next.startsWith('finish:')){await finishRecovery(next.slice(7));return;}
   context=await rpc('status');
   if(context.authorized)await dashboard();else if(context.needs_recovery)recoveryPage('rebind');else throw Error('El autenticador de esta sesión no coincide con el autorizado o el acceso fue revocado.');
 });
 actions(...(next==='login'||next==='reset'?[button('Perdí mi autenticador',async()=>{context=await rpc('status');await deviceRecovery();},'secondary')]:[]),button('Cambiar cuenta',signout,'link'));
}
function recoveryPage(kind){
 view('Verifica el correo de rescate','Completa el segundo mecanismo de recuperación. El código es de un solo uso y vence en 10 minutos.');
 if(context.recovery_email)content.append(e('div',context.recovery_email,'context'));
 actions(button('Enviar código al correo de rescate',async()=>{await mail({action:'recovery',invite_token:kind==='invite'?invitation:null});recoveryVerified=false;message('Envío confirmado. Revisa tu correo de rescate.');}));
 form([{name:'code',label:'Código de rescate',autocomplete:'off',maxlength:64,pattern:'[0-9a-fA-F]{64}'}],'Confirmar correo y activar',async d=>{
   if(!recoveryVerified){if(await rpc('verify_recovery',{p_code:d.code.trim().toLowerCase()})!==true)throw Error('Código inválido, vencido o utilizado. Solicita otro.');recoveryVerified=true;}
   await finishRecovery(kind);
 });
 actions(button('Renovar verificación del autenticador',()=>otpCode('finish:'+kind),'secondary'),button('Cerrar sesión',signout,'link'));
}
async function finishRecovery(kind=invitation?'invite':'rebind'){
 if(!recoveryVerified){recoveryPage(kind);return;}
 if(kind==='invite'){await rpc('activate',{p_token:invitation});invitation=null;}else if(kind==='rotate')await rpc('complete_factor_recovery');else await rpc('rebind_password');
 recoveryVerified=false;context=await rpc('status');
 if(!context.authorized)throw Error('No se pudo confirmar el acceso. Vuelve a verificar.');
 if(resetMode)history.replaceState(null,'',location.pathname);
 await dashboard();
}
function requestChange(){
 view('Cambiar contraseña','Por seguridad, confirma primero tu contraseña actual y el código del autenticador.');
 form([password('current','Contraseña actual')],'Continuar',async d=>{
   await unwrap(client.auth.signInWithPassword({email:account.email,password:d.current}));clearLegacy();context=await rpc('status');await otp('change');
 });actions(button('Volver',dashboard,'secondary'));
}
function changePassword(){
 view('Nueva contraseña','Después de actualizarla, verifica de nuevo el autenticador y el correo de rescate para recuperar los permisos.');
 form(newPasswords,'Actualizar contraseña',async d=>{
   validatePasswords(d);await unwrap(client.auth.updateUser({password:d.password}));clearLegacy();context=await rpc('status');recoveryVerified=false;await otp('login');
 });
 actions(button('Cancelar',signout,'secondary'));
}
async function dashboard(){
 context=await rpc('status');
 if(!context.authorized){await otp('login');return;}
 view('Seguridad y accesos','Tu identidad administrativa está verificada.');
 content.append(e('div',roles[context.role]||context.role,'context'));
 if(context.role==='super_admin'){
   actions(link('Abrir consola administrativa','/admin-console/admin.html'));
   if(context.transition_completed===false){
     content.append(e('p','Una vez que compruebes el acceso a la consola, finaliza la transición para impedir el uso de permisos administrativos anteriores.'));
     actions(button('Finalizar transición de seguridad',async()=>{
       if(!confirm('¿Confirmas que puedes acceder a la consola y deseas cerrar el acceso administrativo heredado?'))return;
       if(await rpc('cutover')!==true)throw Error('No se pudo finalizar. Renueva la verificación del autenticador.');
       await dashboard();message('Transición finalizada.');
     },'secondary'));
   }
   content.append(e('h2','Invitar colaborador'));
   form([email(),email('recovery','Correo de rescate distinto al principal'),{name:'role',label:'Permiso',options:Object.entries(roles).filter(([k])=>!['legacy_admin','super_admin'].includes(k))},{name:'agent_id',label:'ID de agente registrado (solo si corresponde)',required:false}], 'Enviar invitación',async d=>{
     if(d.email.toLowerCase()===d.recovery.toLowerCase())throw Error('Utiliza un correo de rescate distinto.');
     if(d.role==='agente'&&!d.agent_id.trim())throw Error('Indica el ID del agente registrado.');
     await mail({action:'delegate',email:d.email,recovery_email:d.recovery,role:d.role,agent_id:d.role==='agente'?d.agent_id.trim():null});message('Invitación enviada.');
   });
   content.append(e('h2','Colaboradores'));
   const entries=await rpc('list_delegates');
   if(!entries.length)content.append(e('p','Aún no hay colaboradores activos.'));
   for(const a of entries){const row=e('div',null,'entry');const info=e('div',a.email);info.append(e('small',(roles[a.role]||a.role)+' · '+(a.active?'Activo':'Revocado')));row.append(info);if(a.active)row.append(button('Revocar',async()=>{if(!confirm('¿Revocar los permisos de esta cuenta?'))return;if(await rpc('revoke_delegate',{p_user:a.user_id})!==true)throw Error('El permiso ya no está activo.');await dashboard();message('Permiso revocado.');},'danger'));content.append(row);}
   actions(button('Renovar OTP para gestionar permisos',()=>otp('login'),'secondary'));
 }else{
   content.append(e('p','Tu permiso ha sido registrado. El acceso a los módulos específicos se habilitará por separado; esta cuenta no tiene acceso a la consola global.'));
 }
 actions(button('Cambiar contraseña',requestChange,'secondary'),button('Cerrar sesión',signout,'link'));
}
try{
 if(!config||!window.supabase?.createClient)throw Error('No se pudo iniciar la configuración de seguridad.');
 client=window.supabase.createClient(config.url,config.publishableKey,{auth:{storageKey:config.sdkStorageKey,persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
 window.cursappSupabase=client;
 const session=(await unwrap(client.auth.getSession())).session;
 if(session) await start();else login();
}catch(_){view('No se pudo validar el acceso','Usa una cuenta autorizada y, si corresponde, el enlace vigente de tu invitación.');if(client)actions(button('Cambiar cuenta',signout,'secondary'),button('Reintentar',start));}
