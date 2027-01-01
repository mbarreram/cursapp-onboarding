const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=p=>fs.readFileSync(path.resolve(__dirname,'..',p),'utf8');
test('landing routes share current message and preserve public actions',()=>{
 for(const p of ['index.html','landing.html']){
  const html=read(p);assert.match(html,/<h1[^>]*>Finanzas claras\.<span[^>]*>Familias conectadas\.<\/span><\/h1>/);
  for(const label of ['Apoderados vinculados','Distintos colegios','Webpay Plus','Mercado Escolar','Control financiero del curso'])assert.ok(html.includes(label),label);
  for(const href of ['/registro-presidente.html','/registro-apoderado.html','/login.html','/mercado-escolar/mercado-escolar.html'])assert.ok(html.includes('href="'+href+'"'),href);
  assert.match(html,/data-current-year>2027/);assert.match(html,/assets\/current-year\.js/);
 }
});
test('copyright uses Chilean year at local midnight instead of a build year',()=>{
 const code=read('assets/current-year.js');
 for(const [instant,expected] of [['2027-01-01T02:59:59Z','2026'],['2027-01-01T03:00:00Z','2027'],['2028-01-01T03:00:00Z','2028']]){
  const el={textContent:''};const date=class extends Date{constructor(){super(instant)}};
  vm.runInNewContext(code,{Intl,Date:date,document:{querySelectorAll:()=>[el]}});assert.equal(el.textContent,expected);
 }
});
test('historical receipt watermark uses recorded date, not hard-coded 2026 or current year',()=>{
 const guardian=read('assets/apoderado.js'),manual=read('assets/manual-payment-trace-ui-v1.js');
 assert.match(guardian,/receiptV51StampYear">\$\{paidAtDate && !isNaN\(paidAtDate.getTime\(\)\) \? paidAtDate.getFullYear\(\)/);
 assert.doesNotMatch(guardian,/receiptV51StampYear">2026/);assert.doesNotMatch(manual,/getFullYear\(\)\|\|2026/);
 assert.match(read('legal/index.html'),/julio de 2026/);
});
