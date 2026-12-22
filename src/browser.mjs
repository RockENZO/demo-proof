import {chromium} from 'playwright';
import {setTimeout as delay} from 'node:timers/promises';
import {assert,hash} from './config.mjs';
import {JourneyError,blockedRequest,diagnose,stepReason} from './diagnostics.mjs';

async function run(page,step) {
  if(step.action==='wait')await delay(step.ms);
  else if(step.action==='click')await page.locator(step.selector).click({timeout:5000});
  else if(step.action==='fill')await page.locator(step.selector).fill(step.text,{timeout:5000});
  else if(step.action==='press')await page.locator(step.selector).press(step.key==='Space'?' ':step.key,{timeout:5000});
  else if(step.action==='select'){
    // Match the option's value attribute exactly; visible labels can change with copy or locale.
    const selected=await page.locator(step.selector).selectOption({value:step.value},{timeout:5000});
    assert(selected.length===1&&selected[0]===step.value,'Select option was not chosen.');
  }
  else {
    const locator=page.locator(step.selector);const until=Date.now()+5000;let matched=false;
    while(Date.now()<until){
      if(await locator.isVisible()){
        try{
          const text=await locator.innerText({timeout:Math.max(1,Math.min(1000,until-Date.now()))});
          if(text.includes(step.text)&&await locator.isVisible()){matched=true;break;}
        }catch(error){
          // An element may detach between visibility and text reads. Retry within
          // the same deadline; invalid selectors and other errors still fail.
          if(error.name!=='TimeoutError')throw error;
        }
      }
      await delay(50);
    }
    if(!matched)throw Object.assign(new Error('Journey visible-text assertion failed.'),{reason:'text-not-found'});
  }
}

export async function journey(config, {resources=null,videoDir=null,screenshot=null}={}) {
  let browser;try{browser=await chromium.launch();}catch{throw new JourneyError(diagnose({stage:'browser'}));}
  let context;const violations=[];let scriptErrors=0,stage='setup',step=null,reason,unusedAssets=[];const failed=()=>violations.length>0||scriptErrors>0;const fetched=new Map();let fixtureResponses=0,replayedAssets=0;
  try {
    context=await browser.newContext({viewport:config.viewport,serviceWorkers:'block',acceptDownloads:false,...(videoDir?{recordVideo:{dir:videoDir,size:config.viewport}}:{})});
    await context.routeWebSocket('**/*',ws=>{violations.push(blockedRequest('websocket'));ws.close();});
    const cached=new Map((resources??[]).map(r=>[r.path,r]));const origin=new URL(config.url).origin;
    await context.route('**/*',async route=>{
      const request=route.request(),method=request.method();let u;const refuse=(why,status)=>violations.push(blockedRequest(why,{method,url:u,origin,status}));try{u=new URL(request.url());}catch{refuse('invalid');await route.abort();return;}
      if(u.origin!==origin||u.search||u.hash){refuse(u.origin!==origin?'other-origin':'query');await route.abort();return;}
      const fixture=config.fixtures.find(f=>f.path===u.pathname&&f.method===request.method());
      if(fixture){fixtureResponses++;await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(fixture.json)});return;}
      if(method!=='GET'||!config.assets.includes(u.pathname)){refuse('undeclared');await route.abort();return;}
      if(resources){const resource=cached.get(u.pathname);if(!resource){refuse('not-in-bundle');await route.abort();return;}replayedAssets++;await route.fulfill({status:200,contentType:resource.contentType,body:Buffer.from(resource.bodyBase64,'base64')});return;}
      let status;
      try {
        // Do not forward cookies, request bodies or browser authorization headers.
        const response=await fetch(u.href,{redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(5000)});
        status=response.status;assert(status===200,'Declared asset did not return HTTP 200.');const chunks=[];let size=0;
        for await(const chunk of response.body){size+=chunk.length;assert(size<=2_000_000,'Asset exceeds 2 MB.');chunks.push(Buffer.from(chunk));}const body=Buffer.concat(chunks);
        const contentType=response.headers.get('content-type')??'application/octet-stream';assert(contentType.length<=200&&!/[\r\n]/.test(contentType),'Invalid asset content type.');
        const resource={path:u.pathname,contentType,bodyBase64:body.toString('base64'),sha256:hash(body)};fetched.set(u.pathname,resource);assert([...fetched.values()].reduce((n,r)=>n+Buffer.byteLength(r.bodyBase64,'base64'),0)<=8_000_000,'Assets exceed 8 MB.');
        await route.fulfill({status:200,contentType,body});
      }catch{if(status!==undefined&&status!==200)refuse('asset-status',status);else refuse('asset-failed');await route.abort();}
    });
    const page=await context.newPage();page.on('pageerror',()=>{scriptErrors++;});stage='load';await page.goto(config.url,{waitUntil:'load',timeout:10_000});
    let assertions=0;
    for(const [index,current] of config.steps.entries()){
      stage='step';step={number:index+1,total:config.steps.length,action:current.action};
      try{await run(page,current);}catch(error){reason=error.reason??stepReason(error);throw error;}
      if(current.action==='expectText')assertions++;
    }
    stage='finish';step=null;
    await delay(200);assert(!failed(),'Journey failed its network or application-error gate.');
    const screenshotBytes=screenshot?await page.screenshot({fullPage:false}):null;const video=page.video();await context.close();context=null;
    assert(!failed(),'Journey failed its network or application-error gate.');
    if(!resources){unusedAssets=config.assets.filter(p=>!fetched.has(p));assert(!unusedAssets.length,'A declared asset was never observed; trim the allowlist or exercise it.');}
    return {resources:resources??[...fetched.values()],assertions,fixtureResponses,replayedAssets,videoPath:video?await video.path():null,screenshotBytes,networkPolicy:resources?'All HTTP requests fulfilled locally or aborted; no asset fetches.':'Only declared same-origin GET assets fetched; fixture APIs fulfilled locally.'};
  }catch{throw new JourneyError(diagnose({stage,step,reason,requests:violations,scriptErrors,unusedAssets}));}
  finally{if(context)await context.close().catch(()=>{});await browser.close();}
}
