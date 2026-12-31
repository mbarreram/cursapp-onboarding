/* Synthetic responsive browser checks; never connect to production or Supabase. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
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
          level:'7°',letter:'D',school_year:2026,is_primary:false
        });
      });
      const card=page.locator('.mxRoleContextCard');
      assert.equal(await card.isVisible(),true);
      assert.equal(await page.locator('.apoHeaderCourse').isHidden(),true);
      assert.equal(await page.getByRole('link',{name:'Cambiar alumno'}).getAttribute('href'),'/alumnos.html?elegir=1');
      assert.equal(await card.evaluate(el=>el.scrollWidth<=el.clientWidth &&
        [...el.querySelectorAll('strong')].every(value=>value.scrollWidth<=value.clientWidth && getComputedStyle(value).whiteSpace==='normal')),true,'Card overflow: '+width);
      await page.locator('[data-tab=home]').evaluate(el=>el.classList.remove('active'));
      assert.equal(await page.locator('.apoHeaderCourse').isVisible(),true);
      console.log('Chrome '+width+' px: card, long names and compact header OK');
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
