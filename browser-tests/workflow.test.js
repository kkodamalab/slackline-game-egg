import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
let browser, server, origin;
before(async()=>{
 const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise(r=>socket.close(r));
 origin=`http://127.0.0.1:${port}`;
 server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port)},stdio:'pipe'});
 for(let i=0;i<100;i++){try{const r=await fetch(origin);if(r.ok)break;}catch{}await delay(50);if(i===99)throw new Error('Server did not become ready');}
 const executablePath=process.env.BROWSER_PATH || (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined);
 browser=await chromium.launch({executablePath,channel:process.env.BROWSER_CHANNEL || undefined,headless:true,args:['--no-sandbox','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
});
after(async()=>{await browser?.close();server?.kill();});
async function pageFor({clock=true, mobile=false}={}){
 const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1100,height:850},acceptDownloads:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.errors=errors;
 if(clock)await page.clock.install();await page.goto(origin);return page;
}
async function pcStart(page,mode='KEEP',type='EGG'){
 await page.click(`[data-game-mode="${mode}"]`);await page.click(`[data-object="${type}"]`);
 await page.selectOption('#mode','test');await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(3100);
}
for(const mode of ['KEEP','STAR','SURVIVAL'])test(`PC ${mode}: complete, results, CSV, gift without photos`,async()=>{
 const page=await pageFor();try{
 await pcStart(page,mode);await page.clock.runFor(mode==='SURVIVAL'?61000:31000);
 assert.equal(await page.locator('#result').isVisible(),true);
 const stats=JSON.parse(await page.locator('#metrics').textContent());assert.equal(stats.gameMode,mode);assert.equal(stats.dropCount,0);assert.equal(stats.starCount,mode==='STAR'?15:0);
 await page.locator('#research').evaluate(e=>e.open=true);
 const csvPromise=page.waitForEvent('download');await page.click('#samples-csv');const csv=await csvPromise;
 const stream=await csv.createReadStream();let text='';for await(const chunk of stream)text+=chunk;
 assert.ok(text.includes('eggPosition'));assert.ok(text.includes('trackingConfidence'));assert.ok(text.includes(mode));assert.ok(!text.includes('data:image'));
 await page.click('#gift-open');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);
 const pngPromise=page.waitForEvent('download');await page.click('#gift-save');const png=await pngPromise;const data=await png.createReadStream();const chunks=[];for await(const c of data)chunks.push(c);const bytes=Buffer.concat(chunks);
 assert.equal(bytes.subarray(1,4).toString(),'PNG');assert.equal(bytes.readUInt32BE(16),1080);assert.equal(bytes.readUInt32BE(20),1620);
 assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('SURVIVAL falls immediately; pause freezes and resume/replay work',async()=>{
 const page=await pageFor();try{
 await pcStart(page,'SURVIVAL','SOCCER_BALL');await page.clock.runFor(1000);await page.click('#pause');const time=await page.locator('#time').textContent();
 await page.clock.runFor(5000);assert.equal(await page.locator('#time').textContent(),time);
 await page.click('#resume');await page.locator('#tilt').fill('30');await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(10000);
 const stats=JSON.parse(await page.locator('#metrics').textContent());assert.equal(stats.dropCount,1);assert.ok(stats.survivalTime<10);
 await page.click('#again');assert.equal(await page.locator('#start').isDisabled(),true);await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(3100);assert.equal(await page.locator('#play').isVisible(),true);
 assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('JPEG, PNG, WebP crop, bad image recovery, photo gift and erasure',async()=>{
 const page=await pageFor({mobile:true});try{
 for(const [type,mime] of [['IMAGE_FILE','image/jpeg'],['IMAGE_FILE','image/png'],['IMAGE_FILE','image/webp']]){
 await page.click(`[data-object="${type}"]`);
 const encoded=await page.evaluate(mime=>{const c=document.createElement('canvas');c.width=1200;c.height=800;const x=c.getContext('2d');x.fillStyle='red';x.fillRect(0,0,1200,800);return c.toDataURL(mime).split(',')[1];},mime);
 await page.setInputFiles('#image-file',{name:'test.'+mime.split('/')[1],mimeType:mime,buffer:Buffer.from(encoded,'base64')});
 await page.waitForSelector('#crop-controls:not([hidden])');await page.locator('#crop-zoom').fill('2');await page.locator('#crop-zoom').dispatchEvent('input');await page.click('#use-image');
 assert.equal(await page.locator(`[data-object="${type}"] img`).count(),1);
 }
 await page.setInputFiles('#image-file',{name:'bad.png',mimeType:'image/png',buffer:Buffer.from('invalid')});await page.waitForFunction(()=>document.getElementById('image-status').textContent.includes('読み込めません')); 
 await page.click('[data-game-mode="STAR"]');await page.selectOption('#mode','test');await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(3100);assert.equal(await page.locator('#egg img').count(),1);
 await page.clock.runFor(31000);const stats=JSON.parse(await page.locator('#metrics').textContent());assert.equal(stats.starCount,15);assert.equal(stats.objectType,'IMAGE_FILE');
 const storage=await page.evaluate(()=>localStorage.getItem('keep-the-egg:last-trial'));assert.ok(!storage.includes('data:image'));
 await page.click('#gift-open');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);await page.click('#gift-discard');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);
 await page.click('#gift-back');await page.click('#other-game');assert.equal(await page.locator('[data-object="IMAGE_FILE"] img').count(),0);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('BODY AXIS camera integration with simulated 33 landmarks: lost tracking pauses, switch stops camera',async()=>{
 const page=await pageFor({clock:false});try{
 await page.route('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@*/vision_bundle.mjs',r=>r.fulfill({contentType:'application/javascript',body:`
 export const FilesetResolver={forVisionTasks:async()=>({})};
 export const PoseLandmarker={createFromOptions:async()=>({close(){},detectForVideo(){return {landmarks:window.simulateLoss?[]:[Array.from({length:33},(_,i)=>({x:i===11||i===23?.4:.6,y:i===11||i===12?.2:.6,visibility:.95,presence:.95}))]};}})};
 `}));
 await page.selectOption('#mode','body');await page.click('#connect');await page.waitForFunction(()=>!document.getElementById('center').disabled);await page.click('#center');await page.click('#start');await page.waitForFunction(()=>document.body.dataset.phase==='play');
 assert.equal(await page.locator('#body-preview').isVisible(),true);
 await page.evaluate(()=>window.simulateLoss=true);await page.waitForSelector('#pause-panel:not([hidden])');assert.ok((await page.locator('#pause-reason').textContent()).includes('からだ'));
 const time=await page.locator('#time').textContent();await page.waitForTimeout(1000);assert.equal(await page.locator('#time').textContent(),time);
 await page.evaluate(()=>window.simulateLoss=false);await page.waitForTimeout(200);await page.click('#resume');assert.equal(await page.locator('#pause-panel').isVisible(),false);
 await page.click('#pause');await page.click('#quit');await page.selectOption('#mode','test');assert.equal(await page.evaluate(()=>document.getElementById('body-video').srcObject),null);assert.equal(await page.locator('#body-preview').isVisible(),false);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('MediaPipe failure offers input fallback and closes camera',async()=>{
 const page=await pageFor({clock:false});try{
 await page.route('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@*/vision_bundle.mjs',r=>r.abort());
 await page.selectOption('#mode','body');await page.click('#connect');await page.waitForFunction(()=>!document.getElementById('connect').disabled);
 assert.equal(await page.evaluate(()=>document.getElementById('body-video').srcObject),null);
 await page.selectOption('#mode','test');await page.waitForFunction(()=>!document.getElementById('center').disabled);await page.click('#center');await page.click('#start');await page.waitForFunction(()=>document.body.dataset.phase==='play');assert.equal(await page.locator('#play').isVisible(),true);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('GiBoard permission in click, rotation and stale input safely pause',async()=>{
 const page=await pageFor();try{
 await page.evaluate(()=>{window.DeviceOrientationEvent.requestPermission=async()=>{window.permissionCalled=true;return 'granted';};});
 await page.selectOption('#mode','sensor');await page.click('#connect');assert.equal(await page.evaluate(()=>window.permissionCalled),true);
 await page.evaluate(()=>window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:0,gamma:0})));
 await page.evaluate(()=>window.sensorPump=setInterval(()=>window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:0,gamma:0})),50));
 await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(3100);await page.evaluate(()=>clearInterval(window.sensorPump));await page.clock.runFor(2600);
 assert.equal(await page.locator('#pause-panel').isVisible(),true);
 await page.evaluate(()=>window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:0,gamma:0})));await page.click('#resume');
 await page.evaluate(()=>screen.orientation.dispatchEvent(new Event('change')));assert.equal(await page.locator('#reset-center').isVisible(),true);
 await page.evaluate(()=>window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:0,gamma:0})));await page.click('#reset-center');assert.equal(await page.locator('#pause-panel').isVisible(),false);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('face camera capture and retake are local; closing camera ends all tracks',async()=>{
 const page=await pageFor({clock:false});try{
 await page.click('[data-object="IMAGE_CAMERA"]');await page.click('#photo-camera');await page.waitForSelector('#capture:not([hidden])');
 await page.evaluate(()=>window.capturedStream=document.getElementById('photo-video').srcObject);await page.click('#capture');
 assert.equal(await page.evaluate(()=>window.capturedStream.getTracks().every(t=>t.readyState==='ended')),true);
 await page.click('#use-image');assert.equal(await page.locator('[data-object="IMAGE_CAMERA"] img').count(),1);
 await page.click('#photo-camera');await page.waitForSelector('#capture:not([hidden])');await page.click('#stop-photo');
 assert.equal(await page.evaluate(()=>document.getElementById('photo-video').srcObject),null);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('slow startup cannot lose a mode or difficulty choice before event registration',async()=>{
 const page=await browser.newPage();let release;const gate=new Promise(resolve=>release=resolve);
 try{
 await page.route('**/src/app.js*',async route=>{await gate;await route.continue();});
 await page.goto(origin,{waitUntil:'commit'});await page.waitForSelector('[data-game-mode="SURVIVAL"]',{state:'attached'});
 assert.equal(await page.locator('[data-game-mode="SURVIVAL"]').isDisabled(),true);
 assert.equal(await page.locator('[data-level="hard"]').isDisabled(),true);assert.equal(await page.locator('#mode').isDisabled(),true);
 release();await page.waitForFunction(()=>document.body.dataset.appReady==='true');
 await page.click('[data-game-mode="SURVIVAL"]');await page.click('[data-level="hard"]');await page.selectOption('#mode','test');
 await page.waitForFunction(()=>!document.getElementById('center').disabled);await page.click('#center');await page.click('#start');await page.waitForFunction(()=>document.body.dataset.phase==='play');
 assert.equal(await page.locator('#time-label').textContent(),'いま');assert.equal(await page.locator('[data-level="hard"]').getAttribute('aria-pressed'),'true');
 }finally{release?.();await page.close();}
});
test('variable time, rolling balls, sound preferences and gift five layouts with editable independent photos',async()=>{
 const page=await pageFor();try{
 await page.locator('#staff').evaluate(e=>e.open=true);await page.selectOption('#audio-alert','whistle');await page.locator('#audio-effects-volume').fill('25');await page.locator('#audio-effects-volume').dispatchEvent('input');await page.selectOption('#audio-voice-mode','SELECT');await page.selectOption('#audio-phrase','まんなか！');await page.selectOption('#audio-event','star');await page.click('#audio-test');
 const prefs=JSON.parse(await page.evaluate(()=>localStorage.getItem('seesaw:audio')));assert.equal(prefs.alert,'whistle');assert.equal(prefs.effectsVolume,.25);assert.equal(prefs.voiceMode,'SELECT');await page.reload();await page.waitForFunction(()=>document.body.dataset.appReady==='true');assert.equal(await page.locator('#audio-alert').inputValue(),'whistle');
 await page.locator('#play-duration').fill('5');await page.locator('#play-duration').dispatchEvent('input');assert.equal(await page.locator('#play-duration-value').textContent(),'5びょう');await pcStart(page,'STAR','BASKETBALL');await page.locator('#tilt').fill('10');await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(900);const rotation1=await page.locator('#egg').evaluate(e=>e.style.transform);await page.clock.runFor(500);assert.notEqual(await page.locator('#egg').evaluate(e=>e.style.transform),rotation1);await page.locator('#tilt').fill('0');await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(4100);
 const stats=JSON.parse(await page.locator('#metrics').textContent());assert.equal(stats.configuredDuration,5);assert.ok(stats.starCount<=2);await page.click('#gift-open');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);
 await page.check('#gift-consent');
 for(const k of ['smile','drawing']){const bytes=await page.evaluate(k=>{const c=document.createElement('canvas');c.width=900;c.height=600;const x=c.getContext('2d');x.fillStyle=k==='smile'?'#ff0000':'#0000ff';x.fillRect(0,0,900,600);return c.toDataURL('image/png').split(',')[1];},k);await page.setInputFiles(`#gift-file-${k}`,{name:k+'.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')});await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);}
 for(const layout of ['A','B','C','D','E'])for(const orientation of ['portrait','landscape']){await page.selectOption('#gift-layout',layout);await page.selectOption('#gift-orientation',orientation);await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);const geometry=await page.locator('#gift-canvas').evaluate(c=>[c.width,c.height]);assert.deepEqual(geometry,orientation==='portrait'?[1080,1620]:[1620,1080]);}
 await page.locator('#gift-zoom-smile').fill('2');await page.locator('#gift-zoom-smile').dispatchEvent('input');await page.locator('#gift-x-smile').fill('1');await page.locator('#gift-x-smile').dispatchEvent('input');await page.selectOption('#gift-background','pink');await page.selectOption('#gift-frame','nature');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);
 const colors=await page.locator('#gift-canvas').evaluate(c=>Array.from(c.getContext('2d').getImageData(400,400,1,1).data));assert.deepEqual(colors.slice(0,3),[0,0,255]); // E uses independent drawing, not smile/object.
 await page.click('#gift-remove-drawing');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);const color=await page.locator('#gift-canvas').evaluate(c=>Array.from(c.getContext('2d').getImageData(400,400,1,1).data));assert.deepEqual(color.slice(0,3),[255,0,0]);
 await page.click('#gift-discard');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);await page.click('#gift-back');await page.click('#other-game');assert.equal(await page.locator('[data-object="IMAGE_FILE"] img').count(),0);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('PHOTO GIFT camera captures and retakes both independent materials, closes all tracks',async()=>{
 const page=await pageFor({clock:false});try{
 await page.selectOption('#mode','test');await page.locator('#play-duration').fill('5');await page.locator('#play-duration').dispatchEvent('input');await page.waitForFunction(()=>!document.getElementById('center').disabled);await page.click('#center');await page.click('#start');await page.waitForSelector('#result:not([hidden])',{timeout:10000});await page.click('#gift-open');
 await page.check('#gift-consent');
 for(const k of ['smile','drawing']){await page.click(`#gift-camera-${k}`);await page.waitForFunction(()=>document.getElementById('gift-video').videoWidth>0);await page.evaluate(()=>window.giftStream=document.getElementById('gift-video').srcObject);await page.click('#gift-capture');assert.equal(await page.evaluate(()=>window.giftStream.getTracks().every(t=>t.readyState==='ended')),true);await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);}
 await page.click('#gift-camera-smile');await page.waitForSelector('#gift-camera-panel:not([hidden])');await page.evaluate(()=>window.giftStream=document.getElementById('gift-video').srcObject);await page.click('#gift-back');assert.equal(await page.evaluate(()=>window.giftStream.getTracks().every(t=>t.readyState==='ended')),true);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
for(const mode of ['KEEP','STAR','SURVIVAL'])test(`autumn countdown ${mode}: 3-2-1-start, frozen physics, no duplicate and full configured duration`,async()=>{
 const page=await pageFor();try{
 await page.click(`[data-game-mode="${mode}"]`);await page.selectOption('#mode','test');await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+500)));await page.locator('#play-duration').fill('5');await page.locator('#play-duration').dispatchEvent('input');await page.clock.runFor(32);await page.click('#center');await page.locator('#tilt').fill('30');await page.locator('#tilt').dispatchEvent('input');await page.click('#start');
 assert.equal(await page.locator('#countdown-number').textContent(),'3');assert.equal(await page.locator('#platform').evaluate(e=>e.style.transform),'rotate(0deg)');assert.ok(await page.locator('#egg').evaluate(e=>Math.abs(parseFloat(e.style.left)-document.getElementById('scene').clientWidth/2)<.01));assert.equal(await page.locator('#stars').textContent(),'0');assert.equal(await page.locator('#time').textContent(),mode==='SURVIVAL'?'0.0':'5');
 await page.clock.runFor(1030);assert.equal(await page.locator('#countdown-number').textContent(),'2');await page.evaluate(()=>document.getElementById('start').dispatchEvent(new MouseEvent('click')));await page.clock.runFor(1030);assert.equal(await page.locator('#countdown-number').textContent(),'1');await page.clock.runFor(900);
 assert.equal(await page.locator('#time').textContent(),mode==='SURVIVAL'?'0.0':'5');assert.ok(await page.locator('#egg').evaluate(e=>Math.abs(parseFloat(e.style.left)-document.getElementById('scene').clientWidth/2)<.01));assert.equal(await page.locator('#stars').textContent(),'0');assert.equal(await page.locator('#result').isVisible(),false);
 await page.clock.runFor(80);assert.equal(await page.locator('#countdown-number').textContent(),'スタート！');assert.equal(await page.evaluate(()=>document.body.dataset.phase),'play');assert.ok(await page.locator('#platform').evaluate(e=>parseFloat(e.style.transform.match(/[-\d.]+/)?.[0])>29));
 await page.locator('#tilt').fill('0');await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(5100);const summary=JSON.parse(await page.locator('#metrics').textContent());assert.equal(summary.configuredDuration,5);assert.ok(Math.abs(summary.trialDuration-5)<1e-7);assert.equal(summary.dropCount,0);assert.ok(Date.parse(summary.startedAt)-Date.parse(summary.preparedAt)>=3000);
 if(mode==='STAR'){assert.equal(await page.locator('#score-label').textContent(),'🍂 ×');assert.equal(summary.leafCount,2);assert.equal(summary.starCount,2);assert.equal(await page.locator('#total-stars').textContent(),'落ち葉を2枚あつめたよ！');assert.equal(await page.locator('#result-leaves span').count(),2);let data;await page.evaluate(()=>window.addEventListener('photo-gift:preview',e=>window.lastGift=e.detail));await page.click('#gift-open');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);data=await page.evaluate(()=>window.lastGift.result);assert.equal(data.leafCount,2);}
 assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('autumn layout centered on desktop, no decorative left panel or mobile horizontal scroll',async()=>{
 const page=await pageFor({clock:false});try{
 await page.waitForFunction(()=>document.body.dataset.appReady==='true');assert.equal(await page.locator('#setup .intro,#setup .preview,#setup-object').count(),0);
 for(const width of [1280,700,390,320]){await page.setViewportSize({width,height:900});const box=await page.locator('.setup-card').boundingBox();assert.ok(Math.abs(box.x+box.width/2-width/2)<2);assert.ok(box.width<=700);if(width===1280)assert.ok(box.width>=600);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
 await page.click('[data-game-mode="STAR"]');assert.ok((await page.locator('[data-game-mode="STAR"]').textContent()).includes('落ち葉'));await page.click('[data-object="SOCCER_BALL"]');assert.equal(await page.locator('#play-title').textContent(),'サッカーボールを落とすな！');assert.equal(await page.locator('#qr canvas').count(),1);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('countdown hidden tab, calibration invalidation and LOCAL TILT stopped data cancel instead of resuming',async()=>{
 const page=await pageFor();try{
 await page.selectOption('#mode','test');await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(1100);await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});assert.equal(await page.locator('#setup').isVisible(),true);assert.ok((await page.locator('#status').textContent()).includes('3から'));
 await page.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,get:()=>false}));await page.clock.runFor(5000);assert.equal(await page.locator('#play').isVisible(),false);await page.click('#start');assert.equal(await page.locator('#countdown-number').textContent(),'3');await page.clock.runFor(1100);await page.click('#pause');assert.equal(await page.locator('#setup').isVisible(),true);
 await page.evaluate(()=>window.DeviceOrientationEvent.requestPermission=async()=> 'granted');await page.selectOption('#mode','sensor');await page.click('#connect');await page.evaluate(()=>window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:0,gamma:0})));await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(2600);assert.equal(await page.locator('#setup').isVisible(),true);assert.ok((await page.locator('#status').textContent()).includes('とぎれ'));
 await page.evaluate(()=>window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:0,gamma:0})));await page.clock.runFor(32);await page.click('#start');assert.equal(await page.locator('#countdown-number').textContent(),'3');await page.evaluate(()=>screen.orientation.dispatchEvent(new Event('change')));assert.equal(await page.locator('#setup').isVisible(),true);await page.clock.runFor(32);assert.equal(await page.locator('#start').isDisabled(),true);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('BODY AXIS loss during countdown returns to setup and cannot start itself on recovery',async()=>{
 const page=await pageFor({clock:false});try{
 await page.route('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@*/vision_bundle.mjs',r=>r.fulfill({contentType:'application/javascript',body:`export const FilesetResolver={forVisionTasks:async()=>({})};export const PoseLandmarker={createFromOptions:async()=>({close(){},detectForVideo(){return {landmarks:window.simulateLoss?[]:[Array.from({length:33},(_,i)=>({x:i===11||i===23?.4:.6,y:i===11||i===12?.2:.6,visibility:.95,presence:.95}))]};}})};`}));
 await page.selectOption('#mode','body');await page.click('#connect');await page.waitForFunction(()=>!document.getElementById('center').disabled);await page.click('#center');await page.click('#start');await page.evaluate(()=>window.simulateLoss=true);await page.waitForSelector('#setup:not([hidden])');assert.ok((await page.locator('#status').textContent()).includes('からだ'));await page.evaluate(()=>window.simulateLoss=false);await page.waitForFunction(()=>!document.getElementById('start').disabled);assert.equal(await page.locator('#play').isVisible(),false);await page.click('#start');assert.equal(await page.locator('#countdown-number').textContent(),'3');assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('leaf award flies to counter, background stays bounded and pause freezes decorative animation',async()=>{
 const page=await pageFor({clock:false});try{
 await page.click('[data-game-mode="STAR"]');await page.selectOption('#mode','test');await page.waitForFunction(()=>!document.getElementById('center').disabled);await page.click('#center');await page.click('#start');await page.waitForFunction(()=>document.body.dataset.phase==='play');assert.equal(await page.locator('#leaf-background .drifting-leaf').count(),8);assert.equal(await page.locator('#leaf-background').isVisible(),true);
 await page.waitForSelector('.collected-leaf',{state:'attached',timeout:5000});await page.waitForFunction(()=>Number(document.getElementById('stars').textContent)>=1);await page.click('#pause');assert.equal(await page.locator('.drifting-leaf').first().evaluate(e=>getComputedStyle(e).animationPlayState),'paused');const score=await page.locator('#stars').textContent();await page.waitForTimeout(1000);assert.equal(await page.locator('#stars').textContent(),score);await page.click('#resume');assert.equal(await page.locator('.drifting-leaf').first().evaluate(e=>getComputedStyle(e).animationPlayState),'running');assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('countdown sound waits for asynchronous AudioContext activation and respects mute',async()=>{
 const page=await pageFor();try{
 await page.evaluate(()=>{window.tones=[];window.AudioContext=class {constructor(){this.state='suspended';this.currentTime=0;this.destination={};}async resume(){await Promise.resolve();this.state='running';}createOscillator(){let hz;return {frequency:{setValueAtTime(n){hz=n;}},connect(){},disconnect(){},start(){window.tones.push(hz);},stop(){}};}createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}};}};});
 await page.selectOption('#mode','test');await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+500)));await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(3100);assert.deepEqual(await page.evaluate(()=>window.tones),[600,600,600,523,1047]);await page.click('#pause');await page.click('#quit');await page.locator('#staff').evaluate(e=>e.open=true);await page.uncheck('#audio-effects');await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(3100);assert.deepEqual(await page.evaluate(()=>window.tones),[600,600,600,523,1047]);assert.equal(await page.evaluate(()=>document.body.dataset.phase),'play');assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});

test('UI fixes: two image methods, emoji selection, responsive contacts and shared survival wording',async()=>{
 const page=await pageFor();try{
 assert.equal(await page.locator('#object-title').count(),0);assert.equal(await page.locator('#setup h1').textContent(),'シーソーゲーム');
 assert.equal(await page.locator('[data-object^="MY_"]').count(),0);assert.equal(await page.locator('[data-object^="IMAGE_"]').count(),2);
 assert.equal(await page.locator('#object-style').count(),0);
 for(const type of ['EGG','SOCCER_BALL','BASKETBALL','APPLE','CHICK','PEAR','CHESTNUT','MAPLE','LEAF','PUMPKIN','MUSHROOM']){await page.click(`[data-object="${type}"]`);assert.equal(await page.locator(`[data-object="${type}"] canvas`).count(),1);}
 for(const [width,height] of [[390,844],[1100,850],[844,390]]){
 await page.setViewportSize({width,height});await page.locator('#play-duration').fill('5');await page.locator('#play-duration').dispatchEvent('input');await pcStart(page,'KEEP','SOCCER_BALL');
 for(const tilt of ['0','-30','30']){
 await page.locator('#tilt').fill(tilt);await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(150);
 const contact=await page.evaluate(()=>{const scene=document.getElementById('scene'),p=document.querySelector('.pivot'),board=document.getElementById('platform'),egg=document.getElementById('egg');const ground=document.querySelector('.hill').getBoundingClientRect();const rect=p.getBoundingClientRect(),b=board.getBoundingClientRect(),e=egg.getBoundingClientRect(),s=scene.getBoundingClientRect();const a=new DOMMatrix(getComputedStyle(board).transform),cx=parseFloat(egg.style.left),cy=parseFloat(egg.style.top);return {groundError:rect.bottom-ground.top,pivotError:rect.top-(parseFloat(getComputedStyle(scene).getPropertyValue('--pivot-y'))+s.top),normalDistance:((cx-scene.clientWidth/2)*a.b-(cy-parseFloat(getComputedStyle(scene).getPropertyValue('--pivot-y')))*a.a),radius:egg.offsetWidth/2};});
 assert.ok(Math.abs(contact.groundError)<1);assert.ok(Math.abs(contact.pivotError)<1);assert.ok(Math.abs(contact.normalDistance-(9+contact.radius))<.1);
 }
 await page.click('#pause');await page.click('#quit');
 }
 await pcStart(page,'SURVIVAL','CHESTNUT');await page.clock.runFor(5200);assert.equal(await page.locator('#total-stars').textContent(),'5.0秒 バランスできた！');await page.click('#gift-open');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);assert.equal(await page.locator('#gift-reuse').isDisabled(),true);assert.ok((await page.locator('#gift-reuse-note').textContent()).includes('ありません'));assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('participant confirmation erases game and gift photos, research data and preserves staff settings',async()=>{
 const page=await pageFor();try{
 await page.click('[data-level="hard"]');await page.locator('#staff').evaluate(e=>e.open=true);await page.locator('#audio-effects-volume').fill('25');await page.locator('#audio-effects-volume').dispatchEvent('input');
 await page.click('[data-object="IMAGE_FILE"]');const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=200;c.height=100;c.getContext('2d').fillRect(0,0,200,100);return c.toDataURL().split(',')[1];});await page.setInputFiles('#image-file',{name:'face.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});await page.waitForSelector('#crop-controls:not([hidden])');await page.click('#use-image');
 await page.locator('#play-duration').fill('5');await page.locator('#play-duration').dispatchEvent('input');await page.selectOption('#mode','test');await page.clock.runFor(32);await page.click('#center');await page.click('#start');await page.clock.runFor(8300);await page.click('#gift-open');await page.click('#gift-reuse');assert.ok((await page.locator('#gift-status').textContent()).includes('了承'));await page.check('#gift-consent');await page.click('#gift-reuse');await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);
 const original=await page.locator('[data-object="IMAGE_FILE"] img').getAttribute('src');await page.locator('#gift-zoom-smile').fill('3');await page.locator('#gift-zoom-smile').dispatchEvent('input');assert.equal(await page.locator('[data-object="IMAGE_FILE"] img').getAttribute('src'),original);
 const replacement=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=100;c.height=100;const x=c.getContext('2d');x.fillStyle='red';x.fillRect(0,0,100,100);return c.toDataURL().split(',')[1];});await page.setInputFiles('#gift-file-smile',{name:'other.png',mimeType:'image/png',buffer:Buffer.from(replacement,'base64')});await page.waitForFunction(()=>!document.getElementById('gift-save').disabled);assert.equal(await page.locator('[data-object="IMAGE_FILE"] img').getAttribute('src'),original);
 page.once('dialog',d=>d.dismiss());await page.click('#new-participant');assert.equal(await page.locator('#gift').isVisible(),true);assert.ok(await page.evaluate(()=>!!localStorage.getItem('keep-the-egg:last-trial')));
 page.once('dialog',d=>d.accept());await page.click('#new-participant');assert.equal(await page.locator('#setup').isVisible(),true);assert.equal(await page.locator('[data-object^="IMAGE_"] img').count(),0);assert.equal(await page.evaluate(()=>localStorage.getItem('keep-the-egg:last-trial')),null);assert.equal(await page.locator('#metrics').textContent(),'');assert.equal(await page.locator('[data-level="hard"]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#audio-effects-volume').inputValue(),'25');assert.equal(await page.locator('#play-duration').inputValue(),'5');assert.equal(await page.locator('#gift-consent').isChecked(),false);assert.equal(await page.locator('#gift-transfer').isVisible(),false);assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});
test('both sports balls in emoji roll above tilted board and separate only when falling',async()=>{
 const page=await pageFor();try{
 for(const type of ['SOCCER_BALL','BASKETBALL']){
 await page.locator('#play-duration').fill('30');await page.locator('#play-duration').dispatchEvent('input');await pcStart(page,'KEEP',type);
 assert.equal(await page.locator('#egg canvas').count(),1);
 const before=await page.locator('#egg').evaluate(e=>e.style.transform);await page.locator('#tilt').fill('30');await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(800);assert.notEqual(await page.locator('#egg').evaluate(e=>e.style.transform),before);
 let falling=false;for(let n=0;n<100;n++){await page.clock.runFor(100);if(await page.locator('#egg').evaluate(e=>Number(e.style.opacity)<.95)){falling=true;break;}}
 assert.ok(falling);await page.clock.runFor(1600);await page.locator('#tilt').fill('0');await page.locator('#tilt').dispatchEvent('input');await page.clock.runFor(32);assert.equal(await page.locator('#egg').evaluate(e=>e.style.opacity),'1');await page.click('#pause');await page.click('#quit');
 }
 assert.deepEqual(page.errors,[]);
 }finally{await page.close();}
});

const winter = [
 ['SANTA','🎅','サンタ'], ['CHRISTMAS_TREE','🎄','クリスマスツリー'],
 ['SNOWMAN','⛄','雪だるま'], ['SNOWFLAKE','❄️','雪の結晶'], ['PRESENT','🎁','プレゼント']
];
test('winter cards fit and accept taps on desktop and mobile', async()=>{
 for(const viewport of [{width:1100,height:850},{width:390,height:844},{width:320,height:568}]){
  const page=await browser.newPage({viewport,hasTouch:true});
  try {
   await page.goto(origin);
   for(const [type,emoji,label] of winter){
    const card=page.locator(`[data-object="${type}"]`);
    assert.equal(await card.textContent(),label);
    await card.tap({timeout:5000});
    assert.equal(await card.getAttribute('aria-pressed'),'true');
    assert.equal(await card.locator('canvas').getAttribute('aria-label'),emoji);
    const box=await card.boundingBox();
    assert.ok(box.x>=0 && box.x+box.width<=viewport.width);
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=el.closest('fieldset').getBoundingClientRect().bottom));
   }
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && scrollY>0));
  } finally {await page.close();}
 }
});
for(const [type,emoji] of winter)test(`winter ${type}: contact, tilt, pause, fall and replay`,async()=>{
 const page=await pageFor();
 try {
  await pcStart(page,'SURVIVAL',type);
  const egg=page.locator('#egg canvas');
  assert.equal(await egg.getAttribute('aria-label'),emoji);
  assert.ok(await egg.evaluate(c=>c.getContext('2d').getImageData(0,252,256,4).data.some((v,i)=>i%4===3 && v>16)));
  const x=()=>page.locator('#egg').evaluate(el=>parseFloat(el.style.left));
  const center=await x();
  await page.locator('#tilt').fill('-30');
  await page.clock.runFor(700);
  assert.ok(await x()<center);
  await page.click('#pause');
  const paused=await x();
  await page.clock.runFor(1000);
  assert.equal(await x(),paused);
  await page.click('#resume');
  await page.locator('#tilt').fill('30');
  await page.clock.runFor(1500);
  assert.ok(await x()>center);
  await page.clock.runFor(8000);
  assert.equal(JSON.parse(await page.locator('#metrics').textContent()).dropCount,1);
  await page.click('#again');
  await page.clock.runFor(32);
  await page.click('#center');
  await page.click('#start');
  await page.clock.runFor(3100);
  assert.ok(await egg.isVisible());
  assert.equal(await egg.getAttribute('aria-label'),emoji);
  assert.deepEqual(page.errors,[]);
 } finally {await page.close();}
});
