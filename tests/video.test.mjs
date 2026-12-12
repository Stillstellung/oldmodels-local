import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {verifyVideo} from '../web/features/video/verify.ts';
import {videoRequest} from '../web/features/video/inference.ts';
import {videoModels} from '../web/features/video/catalog.ts';
const request={model:'text2video-zero',text:'A running horse',seed:42,guidance:7.5,motion_x:12,motion_y:12};
test('video workload accepts signed motion and rejects arbitrary cost parameters',()=>{
 assert.deepEqual(videoRequest(request),request);
 for(const change of [{seed:-1},{seed:2**32},{seed:true},{motion_x:NaN},{motion_y:21},{guidance:0},{text:''},{text:'x'.repeat(301)},{model:'other'},{frames:9000}])assert.throws(()=>videoRequest({...request,...change}));
 assert.equal(videoRequest({...request,motion_x:-20}).motion_x,-20);
});
test('only Text2Video-Zero requires classifier-free guidance above one',()=>{
 assert.throws(()=>videoRequest({...request,guidance:1}));
 assert.equal(videoRequest({...request,guidance:1.5}).guidance,1.5);
 assert.equal(videoRequest({model:'modelscope',text:'Beach',seed:42,steps:20,guidance:1}).guidance,1);
});
test('video catalog includes planned and proprietary entries chronologically',()=>{
 assert.deepEqual(videoModels.map(m=>m.date),videoModels.map(m=>m.date).sort());
 assert.equal(new Set(videoModels.map(m=>m.id)).size,videoModels.length);
 assert.deepEqual(videoModels.filter(m=>m.status==='prototype').map(m=>m.id),['cogvideo','modelscope','text2video-zero']);
 assert.equal(videoModels.find(m=>m.id==='sora').status,'missing');
});
// The real smoke output is checked after generation without spending on another call.
if(process.env.OLD_MODELS_VIDEO_SMOKE)test('actual encoded clip matches requested profile and hashes',()=>{
 const result=JSON.parse(readFileSync(process.env.OLD_MODELS_VIDEO_SMOKE));
 verifyVideo(result,{...request,text:'A horse galloping through a meadow'});
 for(const change of [{frames:16},{artifact_lock_sha256:'0'.repeat(64)},{sha256:'0'.repeat(64)},{parameters:{...result.receipt.parameters,seed:1}}])assert.throws(()=>verifyVideo({...result,receipt:{...result.receipt,...change}},result.receipt.parameters));
 const mp4=Buffer.from(result.mp4,'base64'),poster=Buffer.from(result.poster,'base64'),r=result.receipt;
 assert.equal(mp4.toString('ascii',4,8),'ftyp');assert.equal(mp4.length,r.bytes);
 assert.equal(createHash('sha256').update(mp4).digest('hex'),r.sha256);
 assert.equal(createHash('sha256').update(poster).digest('hex'),r.poster_sha256);
 assert.deepEqual([r.width,r.height,r.frames,r.fps,r.duration_seconds],[512,512,8,4,2]);
 assert.deepEqual(videoRequest(r.parameters),{...request,text:'A horse galloping through a meadow'});
 assert.equal(new Set(r.frame_rgb_sha256).size,8);
});

test('CogVideo normalizes the same Chinese prompt accepted by its historical worker',()=>{
 const request={model:'cogvideo',text:' 一只熊猫在草地上行走 ',seed:1234};
 assert.equal(videoRequest(request).text,'一只熊猫在草地上行走');
 for(const text of ['An English prompt','熊猫\n行走','熊'.repeat(101)])assert.throws(()=>videoRequest({...request,text}));
});
