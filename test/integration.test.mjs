import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createExampleServer} from '../examples/weather/server.mjs';
import {capture,replay,verify,JourneyError} from '../src/index.mjs';
import {hash} from '../src/config.mjs';
const sample=JSON.parse(await readFile(new URL('../examples/weather/demo-proof.json',import.meta.url),'utf8'));
async function serve(server){await new Promise(r=>server.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+server.address().port+'/';}
async function close(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
async function area(run){const root=await mkdtemp(join(tmpdir(),'demo-proof-integration-'));try{await run(root);}finally{await rm(root,{recursive:true,force:true});}}
function short(url){return {...sample,url,viewport:{width:640,height:480},steps:sample.steps.filter(x=>x.action!=='wait')};}
test('approved capture, API-down and server-off replay, checksummed MP4/GIF and no overwrite',()=>area(async root=>{
 const server=createExampleServer();const url=await serve(server);const config=short(url);config.fixtures[0].json={...config.fixtures[0].json,private:'PRIVATE_DO_NOT_EXPORT_42'};const file=join(root,'config.json');await writeFile(file,JSON.stringify(config));let captured;
 try{captured=await capture(file,join(root,'capture'));await assert.rejects(capture(file,join(root,'capture')),/EEXIST/);}finally{await close(server);}
 const text=await readFile(captured.bundle,'utf8');assert.ok(!text.includes('PRIVATE_DO_NOT_EXPORT_42'));assert.ok(!text.includes('ILLUSTRATIVE_UNAPPROVED_FIELD'));const b=JSON.parse(text);assert.equal(b.resources.length,3);assert.deepEqual(Object.keys(b.config.fixtures[0].json),['city','temperatureC','windKph']);
 const out=join(root,'export');const manifest=await replay(captured.bundle,out,{gif:true});assert.equal(manifest.status,'verified-http-replay');assert.equal(manifest.assertions,4);assert.ok(manifest.fixtureResponses>=2);assert.ok(manifest.replayedAssets>=3);assert.equal(manifest.bundleSha256,hash(text));
 for(const [name,entry]of Object.entries(manifest.files)){const bytes=await readFile(join(out,name));assert.equal(hash(bytes),entry.sha256);assert.equal(bytes.length,entry.bytes);assert.ok(bytes.length>0);}
 const checked=await verify(join(out,'manifest.json'),{expectedManifestSha256:hash(await readFile(join(out,'manifest.json')))});assert.equal(checked.status,'verified-artifact-hashes');assert.deepEqual(checked.files,manifest.files);
 assert.ok((await readFile(join(out,'report.html'),'utf8')).includes('not a live service connection'));assert.ok(!(await readdir(out)).some(x=>x.endsWith('.webm')));await assert.rejects(replay(captured.bundle,out),/EEXIST/);
}));
test('unexpected requests fail even when the UI catches the error',()=>area(async root=>{
 const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end('<h1>Ready</h1><script>fetch("/private?token=NOT_APPROVED").catch(()=>{})</script>');});const url=await serve(server);const file=join(root,'config.json');await writeFile(file,JSON.stringify({schemaVersion:1,url,assets:['/'],fixtures:[],steps:[{action:'expectText',selector:'h1',text:'Ready'}]}));
 try{await assert.rejects(capture(file,join(root,'failed')));assert.deepEqual(await readdir(join(root,'failed')),['failure.json']);assert.ok(!(await readFile(join(root,'failed','failure.json'),'utf8')).includes('NOT_APPROVED'));}finally{await close(server);}
}));
test('asset redirects never reach another server',()=>area(async root=>{
 let contacted=0;const foreign=createServer((req,res)=>{contacted++;res.end('No');});const other=await serve(foreign);const server=createServer((req,res)=>{res.writeHead(302,{location:other});res.end();});const url=await serve(server);const file=join(root,'config.json');await writeFile(file,JSON.stringify({schemaVersion:1,url,assets:['/'],fixtures:[],steps:[{action:'expectText',selector:'h1',text:'Ready'}]}));
 try{await assert.rejects(capture(file,join(root,'failed')));assert.equal(contacted,0);}finally{await close(server);await close(foreign);}
}));
test('broken assertions refuse verified export and input tampering is detected',()=>area(async root=>{
 const server=createExampleServer();const url=await serve(server);const c=short(url);const f=join(root,'config.json');await writeFile(f,JSON.stringify(c));let captured;try{captured=await capture(f,join(root,'capture'));}finally{await close(server);}
 const b=JSON.parse(await readFile(captured.bundle,'utf8'));b.config.steps=[{action:'expectText',selector:'#city',text:'Wrong city'}];const bad=join(root,'bad.json');await writeFile(bad,JSON.stringify(b));await assert.rejects(replay(bad,join(root,'failed')));assert.deepEqual(await readdir(join(root,'failed')),['failure.json']);
 b.resources[0].bodyBase64=Buffer.from('Tampered').toString('base64');await writeFile(bad,JSON.stringify(b));await assert.rejects(replay(bad,join(root,'tampered')),/checksum/);
}));
test('response cookies are not persisted or forwarded between asset fetches',()=>area(async root=>{
 const headers=[];const server=createServer((req,res)=>{headers.push(req.headers);res.writeHead(200,{'content-type':req.url==='/'?'text/html':'text/javascript','set-cookie':'private=COOKIE_DO_NOT_EXPORT_42'});res.end(req.url==='/'?'<h1>Ready</h1><script src="/app.js"></script>':'console.log("ready")');});const url=await serve(server);const f=join(root,'config.json');await writeFile(f,JSON.stringify({schemaVersion:1,url,assets:['/','/app.js'],fixtures:[],steps:[{action:'expectText',selector:'h1',text:'Ready'}]}));
 try{const result=await capture(f,join(root,'capture'));assert.ok(headers.length>=2);assert.ok(headers.every(h=>!h.cookie&&!h.authorization));assert.ok(!(await readFile(result.bundle,'utf8')).includes('COOKIE_DO_NOT_EXPORT_42'));}finally{await close(server);}
}));
test('new nested output parents are created without overwriting existing files',()=>area(async root=>{
 const server=createExampleServer();const url=await serve(server);const file=join(root,'config.json');await writeFile(file,JSON.stringify(short(url)));
 try{const r=await capture(file,join(root,'new-parent','capture'));assert.ok((await readFile(r.bundle,'utf8')).includes('sourceConfigSha256'));await writeFile(join(root,'occupied'),'keep');await assert.rejects(capture(file,join(root,'occupied')),/EEXIST/);assert.equal(await readFile(join(root,'occupied'),'utf8'),'keep');}finally{await close(server);}
}));
test('hidden expected text cannot produce a verified capture or replay',()=>area(async root=>{
 const html='<h1 hidden>Ready</h1>';const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end(html);});const url=await serve(server);
 const config={schemaVersion:1,url,assets:['/'],fixtures:[],steps:[{action:'expectText',selector:'h1',text:'Ready'}]};const file=join(root,'config.json');await writeFile(file,JSON.stringify(config));
 try{await assert.rejects(capture(file,join(root,'hidden-capture')));assert.deepEqual(await readdir(join(root,'hidden-capture')),['failure.json']);}finally{await close(server);}
 const bundle={schemaVersion:1,capturedAt:new Date().toISOString(),sourceConfigSha256:hash(JSON.stringify(config)),config,resources:[{path:'/',contentType:'text/html',bodyBase64:Buffer.from(html).toString('base64'),sha256:hash(html)}]};const f=join(root,'bundle.json');await writeFile(f,JSON.stringify(bundle));
 await assert.rejects(replay(f,join(root,'hidden-replay')));assert.deepEqual(await readdir(join(root,'hidden-replay')),['failure.json']);
}));
test('text assertions wait for asynchronously inserted visible elements',()=>area(async root=>{
 const html='<script>setTimeout(()=>{const h=document.createElement("h1");h.textContent="Ready";document.body.append(h)},1500)</script>';const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end(html);});const url=await serve(server);const file=join(root,'config.json');await writeFile(file,JSON.stringify({schemaVersion:1,url,assets:['/'],fixtures:[],steps:[{action:'expectText',selector:'h1',text:'Ready'}]}));
 let captured;try{captured=await capture(file,join(root,'delayed-capture'));assert.equal(captured.assertions,1);}finally{await close(server);}
 const manifest=await replay(captured.bundle,join(root,'delayed-replay'));assert.equal(manifest.assertions,1);assert.equal(manifest.status,'verified-http-replay');
}));
test('press and select steps drive a form through capture and stopped-server replay',()=>area(async root=>{
 const html='<form id="f"><input id="q"><select id="units"><option value="metric">Metric</option><option value="imperial">Imperial</option></select></form><h1 id="out">Idle</h1><p id="u">metric</p><script>document.getElementById("q").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();document.getElementById("out").textContent="Searched "+e.target.value;}});document.getElementById("units").addEventListener("change",e=>{document.getElementById("u").textContent="Units "+e.target.value;});</script>';
 const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end(html);});const url=await serve(server);
 const steps=[{action:'fill',selector:'#q',text:'Adelaide'},{action:'press',selector:'#q',key:'Enter'},{action:'expectText',selector:'#out',text:'Searched Adelaide'},{action:'select',selector:'#units',value:'imperial'},{action:'expectText',selector:'#u',text:'Units imperial'}];
 const file=join(root,'config.json');await writeFile(file,JSON.stringify({schemaVersion:1,url,assets:['/'],fixtures:[],steps}));
 let captured;try{captured=await capture(file,join(root,'capture'));assert.equal(captured.assertions,2);
  // A missing option value must fail the journey instead of leaving the previous choice selected.
  const missing=join(root,'missing.json');await writeFile(missing,JSON.stringify({schemaVersion:1,url,assets:['/'],fixtures:[],steps:[{action:'select',selector:'#units',value:'kelvin'},{action:'expectText',selector:'#u',text:'metric'}]}));
  await assert.rejects(capture(missing,join(root,'missing')));assert.deepEqual(await readdir(join(root,'missing')),['failure.json']);
 }finally{await close(server);}
 const manifest=await replay(captured.bundle,join(root,'export'));assert.equal(manifest.assertions,2);assert.equal(manifest.status,'verified-http-replay');
}));
async function failing(root,name,html,steps,extra={}) {
 const server=createServer((req,res)=>{if(req.url!=='/'){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':'text/html'});res.end(html);});const url=await serve(server);
 const file=join(root,name+'.json');await writeFile(file,JSON.stringify({schemaVersion:1,url,assets:['/'],fixtures:[],steps,...extra}));let error;
 try{await capture(file,join(root,name));}catch(e){error=e;}finally{await close(server);}
 assert.ok(error,name+' must fail');assert.deepEqual(await readdir(join(root,name)),['failure.json']);
 const text=await readFile(join(root,name,'failure.json'),'utf8');const saved=JSON.parse(text);assert.equal(saved.verifiedExport,false);assert.deepEqual(saved.diagnostic,error.diagnostic);assert.equal(saved.summary,error.message);
 return {diagnostic:saved.diagnostic,summary:saved.summary,text};
}
const ready={action:'expectText',selector:'h1',text:'Ready'};
test('a failed journey names the step and reason without quoting its text or the page',()=>area(async root=>{
 const [text,ambiguous,option,css]=await Promise.all([
  failing(root,'text','<h1>PAGE_CONTENT_42</h1>',[{action:'wait',ms:0},{action:'expectText',selector:'h1',text:'STEP_TEXT_42'}]),
  failing(root,'ambiguous','<h1>Ready</h1><button>A</button><button>B</button>',[ready,{action:'click',selector:'button'}]),
  failing(root,'option','<h1>Ready</h1><select><option value="a">A</option></select>',[ready,{action:'select',selector:'select',value:'STEP_TEXT_42'}]),
  failing(root,'css','<h1>Ready</h1>',[ready,{action:'click',selector:'h1:::STEP_TEXT_42'}])]);
 assert.deepEqual(text.diagnostic,{stage:'step',step:{number:2,total:2,action:'expectText'},reason:'text-not-found'});assert.match(text.summary,/^Stopped at step 2 of 2 \(expectText\)/);
 assert.equal(ambiguous.diagnostic.reason,'ambiguous-selector');assert.equal(option.diagnostic.reason,'option-not-found');assert.equal(css.diagnostic.reason,'step-error');
 for(const r of [text,option,css])assert.ok(!/PAGE_CONTENT_42|STEP_TEXT_42/.test(r.text));
}));
test('refused requests are listed by method and literal path only',()=>area(async root=>{
 const html='<h1>Ready</h1><script>for(const [u,m] of [["/api/forecast","POST"],["/api/forecast","POST"],["/search?q=SECRET_42","GET"],["http://127.0.0.1:9/SECRET_42","GET"],["/a%20SECRET_42","GET"]])fetch(u,{method:m,body:m==="POST"?"SECRET_42":undefined}).catch(()=>{});setTimeout(()=>{throw new Error("SECRET_42")},0)</script>';
 const {diagnostic,summary,text}=await failing(root,'network',html,[ready]);
 assert.equal(diagnostic.stage,'finish');assert.equal(diagnostic.scriptErrors,1);assert.equal(diagnostic.blockedRequestCount,4);
 const byReason=(a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:1;
 assert.deepEqual([...diagnostic.blockedRequests].sort(byReason),[{reason:'undeclared',method:'POST',path:'/api/forecast'},{reason:'query',method:'GET',path:'/search'},{reason:'other-origin',method:'GET',pathWithheld:true},{reason:'undeclared',method:'GET',pathWithheld:true}].sort(byReason));
 assert.match(summary,/POST \/api\/forecast: not declared in assets or fixtures/);assert.ok(!text.includes('SECRET_42'));
}));
test('missing and unused declared assets are named',()=>area(async root=>{
 const missing=await failing(root,'missing','<h1>Ready</h1><script src="/app.js"></script>',[ready],{assets:['/','/app.js']});
 assert.deepEqual(missing.diagnostic.blockedRequests,[{reason:'asset-status',method:'GET',path:'/app.js',status:404}]);
 const unused=await failing(root,'unused','<h1>Ready</h1>',[ready],{assets:['/','/old.css']});
 assert.deepEqual(unused.diagnostic,{stage:'finish',unusedAssets:['/old.css']});assert.match(unused.summary,/never requested: \/old\.css/);
}));
test('a failed replay reports the same diagnostic as a failed capture',()=>area(async root=>{
 const html='<h1>Ready</h1>';const config={schemaVersion:1,url:'http://127.0.0.1:9/',assets:['/'],fixtures:[],steps:[{action:'expectText',selector:'h1',text:'Other'}]};
 const f=join(root,'bundle.json');await writeFile(f,JSON.stringify({schemaVersion:1,capturedAt:new Date().toISOString(),sourceConfigSha256:hash('x'),config,resources:[{path:'/',contentType:'text/html',bodyBase64:Buffer.from(html).toString('base64'),sha256:hash(html)}]}));
 await assert.rejects(replay(f,join(root,'out')),e=>e instanceof JourneyError&&e.diagnostic.reason==='text-not-found');
 const saved=JSON.parse(await readFile(join(root,'out','failure.json'),'utf8'));assert.equal(saved.phase,'replay');assert.equal(saved.diagnostic.step.number,1);
}));
test('the CLI explains rejected input and never prints local paths',()=>area(async root=>{
 const cli=args=>new Promise(r=>execFile(process.execPath,['bin/demo-proof.mjs',...args],{cwd:fileURLToPath(new URL('..',import.meta.url))},(error,stdout,stderr)=>r({code:error?.code??0,stderr})));
 const bad=join(root,'bad.json');await writeFile(bad,JSON.stringify({schemaVersion:1,url:'http://127.0.0.1:9/',assets:['/'],fixtures:[],steps:[{action:'click',selector:'a'},{action:'press',selector:'a',key:'SECRET_42'}]}));
 const [step,absent,exists]=await Promise.all([cli(['capture','--config',bad,'--out',join(root,'o')]),cli(['capture','--config',join(root,'none.json'),'--out',join(root,'p')]),(async()=>{const ok=join(root,'ok.json');await writeFile(ok,JSON.stringify({schemaVersion:1,url:'http://127.0.0.1:9/',assets:['/'],fixtures:[],steps:[ready]}));return cli(['capture','--config',ok,'--out',root]);})()]);
 assert.match(step.stderr,/^Step 2: press supports one named key/);assert.match(absent.stderr,/^An input file was not found/);assert.match(exists.stderr,/^The output already exists/);
 for(const r of [step,absent,exists]){assert.equal(r.code,1);assert.ok(!r.stderr.includes(root)&&!r.stderr.includes('SECRET_42'));}
}));
