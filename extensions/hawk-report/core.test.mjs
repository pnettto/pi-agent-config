import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bounds,yesterday,claim,readState,saveState} from '../shared/report-state.mjs';
import {collect} from '../report/core.mjs';
import {publish,checkReport,formatReportCheck} from './core.mjs';

test('yesterday respects local calendar/month boundaries',()=>{
 assert.equal(yesterday(new Date(2026,10,1,1)),'2026-10-31');
 const [a,b]=bounds('2026-11-16');assert.equal(a.getHours(),0);assert.equal(b.getDate(),17);
 assert.throws(()=>bounds('2026-02-30'));
});
test('only one process can claim a day, released locks can retry',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hawk-test-'));
 try {const release=await claim(dir,'2026-11-16');assert.ok(release);assert.equal(await claim(dir,'2026-11-16'),null);await release();const retry=await claim(dir,'2026-11-16');assert.ok(retry);await retry();}
 finally{await rm(dir,{recursive:true,force:true});}
});
test('state is durable and absence differs from published',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hawk-test-'));
 try {assert.equal(await readState(dir,'2026-11-16'),null);await saveState(dir,'2026-11-16',{status:'published'});assert.equal((await readState(dir,'2026-11-16')).status,'published');}
 finally{await rm(dir,{recursive:true,force:true});}
});
test('collect filters timestamps, deduplicates forks, excludes reports but keeps later work',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hawk-test-'));
 const entry=(hour,role,text)=>({type:'message',timestamp:new Date(2026,10,16,hour).toISOString(),message:{role,content:text}});
 const rows=[{type:'session',cwd:'/project'},entry(9,'user','Implement feature'),entry(10,'assistant','Done'),entry(11,'user','Create my Pi report for day, using preferences'),entry(11,'assistant','report'),entry(12,'user','Implement automation'),entry(12,'assistant','Implemented')];
 try {
  await mkdir(join(dir,'project'));await writeFile(join(dir,'project','old-session.jsonl'),rows.map(JSON.stringify).join('\n'));
  await writeFile(join(dir,'fork.jsonl'),rows.map(JSON.stringify).join('\n'));
  const data=await collect(dir,'2026-11-16');assert.equal(data.flatMap(s=>s.messages).length,4);
  assert.deepEqual(await collect(dir,'2026-11-15'),[]);
 } finally{await rm(dir,{recursive:true,force:true});}
});
test('publish replaces an existing note using its revision',async()=>{
 const original=globalThis.fetch;const calls=[];let body;
 globalThis.fetch=async(url,opts)=>{calls.push(opts.method);if(opts.method==='GET')return new Response(JSON.stringify({id:'x',rev:7}));body=JSON.parse(opts.body);return new Response('{"success":true}');};
 try{assert.equal((await publish('https://example.test','token','2026-11-16','report',undefined,'tester')).existing,true);assert.deepEqual(calls,['GET','POST']);assert.equal(body.baseRev,7);}
 finally{globalThis.fetch=original;}
});
test('publish creates a private per-user journal note titled "<username> - dd.mm.yy"',async()=>{
 const original=globalThis.fetch;let body;
 globalThis.fetch=async(url,opts)=>{if(opts.method==='GET')return new Response('',{status:404});body=JSON.parse(opts.body);return new Response('{"success":true}');};
 try{await publish('https://example.test','token','2026-11-16','## Pi report',undefined,'pedronetto');assert.equal(body.day,'2026-11-16');assert.equal(body.isPublic,false);assert.equal(body.baseRev,0);assert.equal(body.id,'pi-report-pedronetto-2026-11-16');assert.equal(body.title,'pedronetto - 16.11.26');}
 finally{globalThis.fetch=original;}
});
test('report check is GET-only, checks current/legacy/recorded IDs and omits bodies',async()=>{
 const original=globalThis.fetch,calls=[];
 const id='pi-report-tester-2026-11-16';
 globalThis.fetch=async(url,opts)=>{
  calls.push({path:url.pathname,method:opts.method});
  if(url.pathname==='/api/notes/index')return new Response(JSON.stringify([{id,day:'2026-11-16'}]));
  if(url.pathname.endsWith('/'+id))return new Response(JSON.stringify({id,title:'tester',day:'2026-11-16',content:'PRIVATE BODY'}));
  return new Response('',{status:404});
 };
 try{
  const result=await checkReport('https://example.test','token','2026-11-16',undefined,'tester',['old-id',id]);
  assert.equal(result.notes.length,3);assert.equal(result.notes[0].status,'visible');
  assert.equal(result.notes[1].status,'missing');assert.equal(result.notes[2].id,'old-id');
  assert.ok(calls.every(c=>c.method==='GET'));assert.equal(calls.length,4);
  assert.ok(!JSON.stringify(result).includes('PRIVATE BODY'));assert.ok(!JSON.stringify(result).includes('token'));
  assert.match(formatReportCheck(result),/Read-only/);
 }finally{globalThis.fetch=original;}
});
test('report check identifies trashed, wrong-date, missing-index and empty notes',async()=>{
 const original=globalThis.fetch,id='pi-report-tester-2026-11-16';
 globalThis.fetch=async(url)=>{
  if(url.pathname==='/api/notes/index')return new Response('[]');
  if(url.pathname.endsWith('/'+id))return new Response(JSON.stringify({id,title:'hidden',deletedAt:1,day:'2026-11-15',content:''}));
  return new Response('',{status:404});
 };
 try{const result=await checkReport('https://example.test','token','2026-11-16',undefined,'tester');assert.equal(result.notes[0].status,'trashed, wrong_date, not_indexed, empty');}
 finally{globalThis.fetch=original;}
});
test('report check rejects invalid responses and authentication errors',async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async()=>new Response('{}');
  await assert.rejects(checkReport('https://example.test','token','2026-11-16'),/Invalid Hawk notes index/);
  globalThis.fetch=async()=>new Response('',{status:401});
  await assert.rejects(checkReport('https://example.test','token','2026-11-16'),/HTTP 401/);
 }finally{globalThis.fetch=original;}
});
test('API failures reject rather than report success',async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response('',{status:401});
 try{await assert.rejects(publish('https://example.test','bad','2026-11-16','report'),/HTTP 401/);}
 finally{globalThis.fetch=original;}
});
