const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const repo=path.resolve(__dirname,'..'),origin='https://landing-fixture.invalid',mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};
(async()=>{const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});try{
 fs.mkdirSync('/tmp/landing-2027',{recursive:true});
 for(const width of [320,390,641,768,980,981,1024,1280,1440]){
  const page=await browser.newPage({viewport:{width,height:width===390?675:width===320?568:width===768?1024:900}});
  await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();const file=path.resolve(repo,'.'+(u.pathname==='/'?'/index.html':u.pathname));const type=mime[path.extname(file)];if(!file.startsWith(repo+path.sep)||!type||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.abort();return route.fulfill({contentType:type,path:file});});
  await page.goto(origin+'/',{waitUntil:'networkidle'});
  const g=await page.evaluate(()=>{const heading=document.querySelector('h1'),r=heading.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(heading);const text=range.getBoundingClientRect();const fit=[...document.querySelectorAll('.payment-copy h2,.payment-copy p,.whatsapp-highlight h2,.whatsapp-highlight p')].every(el=>{const container=el.closest('.highlight-card').getBoundingClientRect(),rg=document.createRange();rg.selectNodeContents(el);const b=rg.getBoundingClientRect();return b.left>=container.left-1&&b.right<=container.right+1;});return{fit,textFits:text.left>=r.left-1&&text.right<=r.right+1,scroll:document.documentElement.scrollWidth,viewport:innerWidth,left:r.left,right:r.right,images:[...document.images].every(i=>i.complete&&i.naturalWidth>0),anchors:[...document.querySelectorAll('a[href^="#"]')].every(a=>!a.hash||a.hash==='#'||document.getElementById(a.hash.slice(1)))};});
  assert.equal(g.scroll,g.viewport,'Horizontal overflow: '+width);assert.ok(g.left>=0&&g.right<=width+1,'Heading fit: '+width);assert.ok(g.textFits,'Text clipping: '+width);assert.ok(g.fit,'Payment or notification text clipping: '+width);assert.ok(g.images,'Missing landing image');assert.ok(g.anchors,'Broken section link');
  assert.equal(await page.locator('h1').count(),1);assert.equal(await page.locator('.mx-money-story').count(),3);assert.ok(await page.locator('#confianza').isVisible());
  const trustFit=await page.evaluate(()=>[...document.querySelectorAll('.mx-money-story,.mx-money-heading,.mx-money-solution,.mx-money-action')].every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1}));assert.ok(trustFit,'Trust section fits viewport: '+width);assert.ok(await page.locator('.mx-primary').isVisible());assert.ok(await page.locator('.mx-secondary').isVisible());
  if(width<=640){
   const mobile=await page.evaluate(()=>{const box=s=>document.querySelector(s).getBoundingClientRect(),photo=box('.mx-hero-media'),title=box('h1'),actions=box('.mx-actions'),benefits=box('.mx-benefits');return{photoFirst:photo.bottom<=title.top+1&&photo.top<innerHeight/3,titleVisible:title.bottom<=innerHeight,actionsEarly:actions.bottom<=benefits.top+1,actionsVisible:actions.bottom<=innerHeight};});
   assert.ok(mobile.photoFirst,'Family photo first: '+width);assert.ok(mobile.titleVisible,'Headline in first screen: '+width);assert.ok(mobile.actionsEarly,'Actions before benefits: '+width);if(width===390)assert.ok(mobile.actionsVisible,'Actions in first mobile screen');
  }
  if(width===390){await page.locator('[data-menu-btn]').click();assert.equal(await page.locator('[data-menu-btn]').getAttribute('aria-expanded'),'true');await page.locator('[data-mobile-menu] a').first().click();assert.equal(await page.locator('[data-menu-btn]').getAttribute('aria-expanded'),'false');}
  if(width>=641){
   const layout=await page.evaluate(()=>{const box=s=>document.querySelector(s).getBoundingClientRect(),copy=box('.mx-hero-copy'),media=box('.mx-hero-media'),stories=[...document.querySelectorAll('.mx-money-story')].map(e=>e.getBoundingClientRect()),pay=box('.payment-highlight'),notice=box('.whatsapp-highlight');return{hero:media.left>=copy.right-1,stories:stories.every(x=>Math.abs(x.top-stories[0].top)<2),side:notice.left>=pay.right-1};});
   assert.ok(layout.hero,'Hero columns: '+width);assert.ok(layout.stories,'Trust columns: '+width);if(width>=981)assert.ok(layout.side,'Payment and notices columns: '+width);
  }
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  if([320,390,768,1280,1440].includes(width))await page.screenshot({path:'/tmp/landing-2027/'+width+'-viewport.png'});
  await page.screenshot({path:'/tmp/landing-2027/'+width+'.png',fullPage:true});await page.close();console.log('PASS',width);
 }
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
