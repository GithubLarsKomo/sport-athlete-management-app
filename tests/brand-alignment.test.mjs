import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const read=p=>readFileSync(new URL('../'+p,import.meta.url));
test('G2UX.4 header, favicon and installed PWA icons use original umbrella motif',()=>{
 const asset=read('site/brand/dr-komorowski-header.png');
 assert.equal(createHash('sha256').update(asset).digest('hex'),'bec43716685270d1ccfc9d350c8ccb8636e9e5bd64d2e6e418d115a345ee5b19');
 const html=read('site/index.html').toString();
 assert.match(html,/src="\/brand\/dr-komorowski-header\.png"/);
 assert.match(html,/>DR\. KOMOROWSKI SPORT<\/p>/);
 assert.deepEqual([...html.matchAll(/<link rel="icon"[^>]*>/g)].map(m=>m[0]),['<link rel="icon" href="/brand/dr-komorowski-header.png" sizes="92x92" type="image/png">']);
 assert.equal(asset.readUInt32BE(16),92); assert.equal(asset.readUInt32BE(20),92);
 assert.match(html,/rel="apple-touch-icon" sizes="180x180" href="\/icons\/sport-komorowski-any-180\.png"/);
 const m=JSON.parse(read('site/manifest.webmanifest'));
 assert.equal(m.start_url,'/');assert.equal(m.theme_color,'#173652');
 assert.equal(m.name,'Dr. Komorowski Sport – Training Control');
 assert.deepEqual(m.icons.map(i=>[i.purpose,i.sizes,i.src]),[
  ['any','192x192','/icons/sport-komorowski-any-192.png'],
  ['maskable','192x192','/icons/sport-komorowski-maskable-192.png'],
  ['any','512x512','/icons/sport-komorowski-any-512.png'],
  ['maskable','512x512','/icons/sport-komorowski-maskable-512.png'],
  ['any','1024x1024','/icons/sport-komorowski-any-1024.png'],
 ]);
 const expected=[
 ['any-180',180,'74edc0089ce9cb67ec3bf8479c703294f444fa10186a8e5422953ed237e2104a'],
 ['any-192',192,'d334fae86d4090f1680c636d0a795a74116ac01eb666e814184edcc02d934389'],
 ['maskable-192',192,'23b28d03c7a3c30dcaab66465e759c2ffedb7d370768c5bfe5ecd9a5bb6d285e'],
 ['any-512',512,'44bebfe11a285602329e055461af91341c1e0c89356f7e8546edf033f051d52a'],
 ['maskable-512',512,'03060b6d23697fd57c8092f326feca1bbf683320a8e8ac7e6946e39dac8ccbfb'],
 ['any-1024',1024,'dea26e968e4b890853e06b06efffdc0255f29246979d59e26212f778720553a0'],
 ];
 for(const [suffix,size,hash] of expected){
  const icon=read('site/icons/sport-komorowski-'+suffix+'.png');
  assert.equal(createHash('sha256').update(icon).digest('hex'),hash);
  assert.equal(icon.readUInt32BE(16),size);assert.equal(icon.readUInt32BE(20),size);
 }
 assert.deepEqual([...html.matchAll(/data-view="([^"]+)"/g)].map(m=>m[1]),['today','plan','journal','recovery','diagnostics','adaptation','settings']);
});
