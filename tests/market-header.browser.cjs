/* Layout regression using the actual HTML/CSS and synthetic badge counts only.
   No authentication, real messages, notifications, or requests to production. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const repo = path.resolve(__dirname,'..');
const pagePath = '/mercado-escolar/mercado-escolar.html';
const fixture = fs.readFileSync(path.join(repo,pagePath),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('<html lang="es">','<html lang="es" data-market-authorized>');
const origin = 'https://market-header-fixture.invalid';
const screenshots = '/tmp/market-header-preview';
const mime = {'.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.woff':'font/woff'};
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
  try {
    fs.mkdirSync(screenshots,{recursive:true});
    for(const width of [320,360,375,390,430,768,1024,1280]) {
      const page=await browser.newPage({viewport:{width,height:865}});
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin) return route.abort();
        if(url.pathname===pagePath) return route.fulfill({contentType:'text/html',body:fixture});
        const file=path.resolve(repo,'.'+decodeURIComponent(url.pathname));
        const contentType=mime[path.extname(file).toLowerCase()];
        if(!file.startsWith(repo+path.sep)||!contentType||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.abort();
        return route.fulfill({contentType,path:file});
      });
      await page.goto(origin+pagePath,{waitUntil:'load'});
      if(width>=1024) await page.evaluate(()=>document.body.classList.add('mx-desktop-active'));
      const header=page.locator('.marketHeaderCompact');
      const title=header.getByRole('heading',{name:'Mercado Escolar'});
      assert.equal(await title.count(),1);
      assert.equal(await header.locator('p').count(),0,'No repeated promotional copy');
      assert.equal(await header.getByRole('button').count(),3);
      await page.evaluate(()=>{
        window.headerClicks=[];
        for(const id of ['btnConversations','btnMarketAlerts','btnMarketMenu'])document.getElementById(id).addEventListener('click',()=>window.headerClicks.push(id));
        for(const id of ['conversationBadge','marketAlertsBadge']){
          const badge=document.getElementById(id);
          badge.textContent='99';
          badge.style.display='grid';
        }
      });
      const bounds=await header.evaluate(el=>{
        const h=el.getBoundingClientRect(),title=el.querySelector('h1'),t=title.getBoundingClientRect(),range=document.createRange();
        range.selectNodeContents(title);
        const logo=el.querySelector('.brandIcon').getBoundingClientRect();
        const buttons=[...el.querySelectorAll('button')].map(button=>{
          const b=button.getBoundingClientRect();
          const badge=button.querySelector('em')?.getBoundingClientRect();
          return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,height:b.height,badge:badge?{left:badge.left,right:badge.right,top:badge.top,bottom:badge.bottom}:null};
        });
        return {left:h.left,right:h.right,top:h.top,bottom:h.bottom,height:h.height,
          logoRight:logo.right,titleLeft:t.left,titleRight:t.right,titleHeight:t.height,
          lineCount:range.getClientRects().length,titleFits:title.scrollWidth<=title.clientWidth+1,
          buttons,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth};
      });
      assert.ok(bounds.height <= (width>=1024?86:76),'Header too tall: '+JSON.stringify({width,bounds}));
      assert.ok(bounds.left>=-1&&bounds.right<=width+1,'Header exceeds viewport: '+width);
      assert.ok(bounds.scrollWidth<=bounds.clientWidth+1&&bounds.titleFits,'Header/title overflow: '+width);
      assert.ok(bounds.logoRight<=bounds.titleLeft+1&&bounds.titleRight<=bounds.buttons[0].left+1,'Header items overlap: '+width);
      assert.ok(bounds.lineCount <= (width>=375?1:2),'Title not compact: '+JSON.stringify({width,bounds}));
      for(let i=0;i<bounds.buttons.length;i++){
        const b=bounds.buttons[i];
        assert.ok(b.width>=44&&b.height>=44,'Touch target too small: '+width);
        assert.ok(b.left>=bounds.left&&b.right<=bounds.right&&b.top>=bounds.top&&b.bottom<=bounds.bottom,'Control clipped: '+width);
        if(i>0)assert.ok(b.left>=bounds.buttons[i-1].right,'Controls overlap: '+width);
        if(b.badge){
          assert.ok(b.badge.right<=bounds.right&&b.badge.top>=bounds.top,'Badge clipped: '+width);
          if(i<bounds.buttons.length-1)assert.ok(b.badge.right<=bounds.buttons[i+1].left,'Badge overlaps next button: '+width);
        }
      }
      for(const name of ['Conversaciones','Notificaciones','Menú Mercado'])await header.getByRole('button',{name,exact:true}).click();
      assert.deepEqual(await page.evaluate(()=>window.headerClicks),['btnConversations','btnMarketAlerts','btnMarketMenu']);
      assert.equal(await page.locator('#searchInput').isVisible(),true);
      const search=await page.locator('#searchInput').boundingBox();
      assert.ok(search.y>=bounds.bottom-1,'Search overlaps header: '+width);
      if([320,390,1280].includes(width))await header.screenshot({path:path.join(screenshots,`market-header-${width}.png`)});
      console.log('Chrome '+width+' px: compact header '+bounds.height+' px, '+bounds.lineCount+' title line(s), touch targets and badges OK');
      await page.close();
    }
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
