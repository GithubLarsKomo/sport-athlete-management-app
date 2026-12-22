import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const read=p=>readFileSync(new URL('../'+p,import.meta.url));
test('G2UX.4 exact header derivative and umbrella copy; product icons stay separate',()=>{
 const asset=read('site/brand/dr-komorowski-header.png');
 assert.equal(createHash('sha256').update(asset).digest('hex'),'bec43716685270d1ccfc9d350c8ccb8636e9e5bd64d2e6e418d115a345ee5b19');
 const html=read('site/index.html').toString();
 assert.match(html,/src="\/brand\/dr-komorowski-header\.png"/);
 assert.match(html,/>DR\. KOMOROWSKI SPORT<\/p>/);
 assert.match(html,/href="\/favicon\.svg"/);
 const m=JSON.parse(read('site/manifest.webmanifest'));
 assert.equal(m.start_url,'/');assert.equal(m.theme_color,'#173652');
 assert.equal(m.name,'Dr. Komorowski Sport – Training Control');
 assert.deepEqual(m.icons.map(i=>i.src),['/icons/app-icon-192.png','/icons/app-icon-512.png','/icons/app-icon-1024.png']);
 assert.deepEqual([...html.matchAll(/data-view="([^"]+)"/g)].map(m=>m[1]),['today','plan','journal','recovery','diagnostics','adaptation','settings']);
});
