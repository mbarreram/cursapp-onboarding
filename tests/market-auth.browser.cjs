const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const repo=path.resolve(__dirname,'..');
const market='/mercado-escolar/mercado-escolar.html';
const id='a1234567-1234-4123-8123-123456789abc';
const detail='/mercado-escolar/publicacion.html?id='+id;
const origin='https://market-auth-fixture.invalid';
const user={id:'b1234567-1234-4123-8123-123456789abc',email:'parent@example.test'};
const context={email:user.email,role:'apoderado',courseKey:'test-course'};
const fixtureSDK=(mode)=>`
window.authCalls={session:0,user:0,restore:0,modules:0,ready:0};
window.fakeUser=${JSON.stringify(user)};
let mode=${JSON.stringify(mode)};
let callback;
const auth={
 getSession:async()=>{authCalls.session++;return {data:{session:mode==='guest'||mode==='restored'?null:{access_token:'fixture',user:fakeUser}}}},
 setSession:async()=>{authCalls.restore++;mode='valid';return {data:{session:{access_token:'fixture',user:fakeUser}}}},
 getUser:async()=>{authCalls.user++;if(mode==='invalid')return {error:{status:401}};if(mode==='offline')return {error:{status:503}};if(mode==='anonymous')return {data:{user:{...fakeUser,is_anonymous:true}}};return {data:{user:fakeUser}}},
 onAuthStateChange:fn=>{callback=fn;return {data:{subscription:{unsubscribe(){}}}}}
};
window.fixtureSignOut=()=>callback('SIGNED_OUT',null);
window.supabase={createClient:()=>({auth})};
`;
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
 try{
  async function scenario(mode,url,cache,expected){
   const ctx=await browser.newContext();
   const page=await ctx.newPage();
   let requested=0,verifiedRequests=0;
   await page.addInitScript(({cache,mode,context})=>{
    if(cache)localStorage.setItem('cursapp_session_v1',JSON.stringify(context));
    if(mode==='restored')localStorage.setItem('cursapp_supabase_auth_session_v1',JSON.stringify({access_token:'fixture',refresh_token:'fixture'}));
   },{cache,mode,context:cache==='other'?{...context,email:'other@example.test'}:context});
   await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.hostname==='cdn.jsdelivr.net')return route.fulfill({contentType:'application/javascript',body:fixtureSDK(mode)});
    if(u.origin!==origin)return route.abort();
    if(u.pathname==='/login.html')return route.fulfill({contentType:'text/html',body:'<h1>Login</h1><script src="/assets/market-return.js"></script><script>MX_MARKET_RETURN.remember()</script>'});
    if(u.pathname.endsWith('.js')&&!['/assets/supabase-config.js','/assets/supabaseClient.js','/assets/market-return.js','/mercado-escolar/assets/mercado-auth-bridge-v1.js'].includes(u.pathname)){
     requested++;
     return route.fulfill({contentType:'application/javascript',body:'window.authCalls.modules++; if (!window.MX_MARKET_AUTH.user()) throw Error("module before auth"); document.addEventListener("DOMContentLoaded",()=>{window.authCalls.ready++});'});
    }
    const normalized = [market.replace('.html',''), '/mercado-escolar/publicacion'].includes(u.pathname) ? u.pathname+'.html' : u.pathname;
    const file=path.resolve(repo,'.'+normalized);
    if(file.startsWith(repo+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()){
      const contentType=normalized.endsWith('.html')?'text/html':u.pathname.endsWith('.js')?'application/javascript':u.pathname.endsWith('.css')?'text/css':'application/octet-stream';
      return route.fulfill({contentType,body:fs.readFileSync(file)});
    }
    return route.fulfill({status:404,body:''});
   });
   await page.goto(origin+url);
   if(expected==='redirect'){
    await page.waitForURL('**/login.html?mercado=*');
    const dest=new URL(page.url()).searchParams.get('mercado');
    assert.equal(dest,url.startsWith('/publicacion.html')?detail:url.replace(/\/publicacion\?/, '/publicacion.html?').replace(/\/mercado-escolar$/, '/mercado-escolar.html'));
    assert.equal(requested,0,'no private scripts for unauthenticated visitor');
    await page.waitForFunction(()=>window.MX_MARKET_RETURN);
    assert.equal(await page.evaluate(()=>window.MX_MARKET_RETURN.consume()),dest);
    assert.equal(await page.evaluate(()=>window.MX_MARKET_RETURN.safe('//evil.example/')),null);
    assert.equal(await page.evaluate(()=>window.MX_MARKET_RETURN.safe('/login.html')),null);
   }else if(expected==='offline'){
    await page.waitForFunction(()=>document.querySelector('#marketAuthStatus button')&&!document.querySelector('#marketAuthStatus button').hidden);
    assert.equal(await page.locator('.marketApp').isVisible(),false);
    assert.equal(requested,0);
   }else{
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-market-authorized')&&window.authCalls.ready===window.authCalls.modules&&window.authCalls.modules>0);
    assert.equal(await page.locator('.marketApp').isVisible(),true);
    assert.equal(await page.evaluate(()=>MX_MARKET_AUTH.user().email),user.email);
    const calls=await page.evaluate(()=>authCalls);
    assert.equal(calls.user,1);
    if(mode==='restored')assert.equal(calls.restore,1);
    assert.equal(calls.ready,calls.modules);
    await page.evaluate(()=>fixtureSignOut());
    await page.waitForURL('**/login.html?mercado=*');
   }
   await ctx.close();
  }
  await scenario('guest',market,false,'redirect');
  await scenario('guest',market,true,'redirect');
  await scenario('guest',detail,false,'redirect');
  await scenario('guest',detail.replace('.html',''),false,'redirect');
  await scenario('guest',market.replace('.html',''),false,'redirect');
  await scenario('guest','/publicacion.html?id='+id,false,'redirect');
  await scenario('invalid',market,true,'redirect');
  await scenario('anonymous',market,true,'redirect');
  await scenario('valid',market,'other','redirect');
  await scenario('offline',market,true,'offline');
  await scenario('valid',market,true,'allowed');
  await scenario('valid',detail,true,'allowed');
  await scenario('restored',market,true,'allowed');
  console.log('13 market authentication scenarios passed');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
