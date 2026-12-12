import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {musicVaeRequest,musicVaeMidi} from '../../web/features/audio/music.ts';
import {readMidi} from '../../web/features/audio/midi.ts';

const {chromium,webkit} = await import(process.env.OLD_MODELS_PLAYWRIGHT
  ? pathToFileURL(process.env.OLD_MODELS_PLAYWRIGHT).href : 'playwright');
const base=process.env.OLD_MODELS_TEST_URL ?? 'http://127.0.0.1:3000';
const url=new URL(base);
assert(['127.0.0.1','localhost'].includes(url.hostname));
const path=url.pathname.replace(/\/$/,'');
const runBrowserModel=process.argv.includes('--musicvae');
for(const engine of [chromium,webkit]){
  const mobile=engine===webkit;
  const browser=await engine.launch(mobile?{}:{channel:'chrome'});
  let step='open';
  try {
    const page=await browser.newPage({viewport:{width:mobile?390:1280,height:844},hasTouch:mobile});
    page.setDefaultTimeout(12000);
    let saved=false,submitted=0,removed=0,checked=0,unexpected=0;
    const keys=new Set();
    const tag=crypto.randomUUID();
    const data={id:'test-media',status:'queued'};
    await page.route('**/*', async route=>{
      const request=route.request(), u=new URL(request.url()), method=request.method();
      if(u.origin!==url.origin)return route.abort();
      const endpoint=u.pathname.slice(path.length);
      if(!endpoint.startsWith('/api/'))return route.continue();
      if(endpoint==='/api/session'&&method==='POST'){
        return route.fulfill({json:{csrf_token:tag,expires_at:new Date(Date.now()+60000).toISOString()}});
      }
      if(endpoint==='/api/media'&&method==='GET'){
        return route.fulfill({json:{models:['vits','text2video-zero','musicvae'],items:[]}});
      }
      if(endpoint==='/api/media/test-media' && method==='GET'){
        checked++;
        return route.fulfill({json:{...data,status:'running'}});
      }
      if(endpoint.startsWith('/api/media')&&request.headers()['x-csrf-token']===tag){
        if(endpoint==='/api/media'&&method==='POST'){
          const key=request.headers()['idempotency-key'];
          assert(key && !keys.has(key));keys.add(key);
          const params=request.postDataJSON();
          if(params.model==='musicvae'){
            const valid=musicVaeRequest(params);
            assert(valid.recipe.sequence.notes.length>0);
            const midi=musicVaeMidi(valid);
            const parsed=readMidi(midi);
            assert.equal(parsed.tracks[0].notes.length,valid.notes.length);
            saved=true;
            return route.fulfill({json:{...data,status:'completed'}});
          }
          assert(['vits','text2video-zero'].includes(params.model));
          if(params.model==='text2video-zero')assert.equal(params.guidance,1.5);
          submitted++;
          return route.fulfill({status:202,json:data});
        }
        if(endpoint==='/api/media/test-media'&&method==='DELETE'){
          removed++;
          return route.fulfill({status:204});
        }
      }
      unexpected++;
      return route.fulfill({status:403,json:{}});
    });
    step='audio';
    await page.goto(base+'/audio');
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('VITS').waitFor();
    if(runBrowserModel){
      step='local MusicVAE';
      await button('Generate melody').click();
      await page.getByText(/Melody ready|could not|invalid melody|too long|produced a rest/).first().waitFor({timeout:100000});
      assert(await page.getByText('Melody ready.').isVisible());
      step='wave playback';
      const audio=page.locator('audio').first();
      const duration=await audio.evaluate(async element=>{await element.play(); const d=element.duration; element.pause(); return d;});
      assert.equal(duration,4);
      step='MIDI save';
      await button('Save to my media').click();
      await page.getByText('Melody saved to your media library.').waitFor();
      assert(saved);
      console.log(engine.name(),'MusicVAE notes, actual four-second synth playback and MIDI validation passed');
    }
    for(const [medium,model,action] of [['audio','VITS','Generate speech'],['video','Text2Video-Zero','Generate video']]){
      step=medium+' admission';
      if(medium==='video'){
        await page.goto(base+'/video');
        await button('ModelScope').click();
        const slider=page.getByRole('slider',{name:'Prompt guidance'});
        await slider.press('Home');
        assert.equal(await slider.inputValue(),'1');
        await button('Text2Video-Zero').click();
        assert.equal(await slider.inputValue(),'1.5');
        await slider.press('Home');
        assert.equal(await slider.inputValue(),'1.5');
      }
      await button(model).click();
      await button(action).click();
      await page.getByRole('status').filter({hasText:'Generating…'}).first().waitFor();
      step=medium+' cancel';
      await button('Cancel').click();
      await page.getByText(/Cancellation requested/).waitFor();
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    }
    await button('CogVideo').click();
    assert(await button('Generate video').isDisabled());
    assert.equal(submitted,2);assert.equal(removed,2);assert(checked>=2);
    assert.equal(unexpected,0);
    console.log(engine.name(),'audio and video queue UI, CSRF, unique submissions, cancellation, disabled worker and viewport passed');
  } catch(error) {
    console.error(engine.name(),step,error.name);
    process.exitCode=1;
  } finally {await browser.close();}
}
