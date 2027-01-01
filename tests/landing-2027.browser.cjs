const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const repo=path.resolve(__dirname,'..'),origin='https://landing-fixture.invalid',mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};
(async()=>{const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});try{
 fs.mkdirSync('/tmp/landing-2027',{recursive:true});
 for(const width of [320,390,768,1280,1440]){
  const page=await browser.newPage({viewport:{width,height:850}});
  await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();const file=path.resolve(repo,'.'+(u.pathname==='/'?'/index.html':u.pathname));const type=mime[path.extname(file)];if(!file.startsWith(repo+path.sep)||!type||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.abort();return route.fulfill({contentType:type,path:file});});
  await page.goto(origin+'/',{waitUntil:'networkidle'});
  const g=await page.evaluate(()=>{const heading=document.querySelector('h1'),r=heading.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(heading);const text=range.getBoundingClientRect();return{textFits:text.left>=r.left-1&&text.right<=r.right+1,scroll:document.documentElement.scrollWidth,viewport:innerWidth,left:r.left,right:r.right,images:[...document.images].every(i=>i.complete&&i.naturalWidth>0),anchors:[...document.querySelectorAll('a[href^="#"]')].every(a=>!a.hash||a.hash==='#'||document.getElementById(a.hash.slice(1)))};});
  assert.equal(g.scroll,g.viewport,'Horizontal overflow: '+width);assert.ok(g.left>=0&&g.right<=width+1,'Heading fit: '+width);assert.ok(g.textFits,'Text clipping: '+width);assert.ok(g.images,'Missing landing image');assert.ok(g.anchors,'Broken section link');
  assert.equal(await page.locator('h1').count(),1);assert.ok(await page.locator('.mx-primary').isVisible());assert.ok(await page.locator('.mx-secondary').isVisible());
  if(width===390){await page.locator('[data-menu-btn]').click();assert.equal(await page.locator('[data-menu-btn]').getAttribute('aria-expanded'),'true');await page.locator('[data-mobile-menu] a').first().click();assert.equal(await page.locator('[data-menu-btn]').getAttribute('aria-expanded'),'false');}
  await page.screenshot({path:'/tmp/landing-2027/'+width+'.png',fullPage:true});await page.close();console.log('PASS',width);
 }
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
