import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {operations,operationNames,planRequest,loadSource,executeRequest,finishResult,parseApiArgs,describeOperations} from './api.mjs';

// Every documented endpoint (docs/api.md) except the retired /api/day/notes pair.
const documented=[
 'POST /api/login','GET /api/auth-check','GET /api/logout','POST /api/verify-password',
 'GET /api/notes','GET /api/notes/{id}','GET /api/tasks','GET /api/reports/{date}','GET /api/search',
 'POST /api/notes/notes','GET /api/notes/notes/{nid}','DELETE /api/notes/notes/{nid}','POST /api/notes/notes/{nid}/trash','POST /api/notes/notes/{nid}/restore',
 'DELETE /api/notes/trash','GET /api/notes/index','GET /api/notes/days','GET /api/notes/notes/{nid}/versions','GET /api/notes/notes/{nid}/versions/{savedAt}','POST /api/notes/notes/{nid}/versions/{savedAt}/restore',
 'GET /api/day','GET /api/range','POST /api/day/tasks','POST /api/day/tasks/move','POST /api/day','GET /api/day/versions','GET /api/day/versions/one','POST /api/day/versions/restore',
 'GET /api/files','POST /api/files','GET /api/files/{id}','POST /api/files/{id}','POST /api/files/{id}/public','DELETE /api/files/{id}','POST /api/files/delete','POST /api/files/migrate',
 'GET /api/public/notes/{nid}','GET /api/public/files/{id}','GET /api/public/collections/{cid}','GET /shared/{nid}','GET /shared/collection/{cid}',
 'GET /api/preferences','POST /api/preferences','GET /api/pomodoro','POST /api/pomodoro',
 'GET /api/admin/export','POST /api/admin/import',
];
test('catalog covers every documented endpoint exactly once',()=>{
 const covered=operationNames.map(n=>`${operations[n].method} ${operations[n].path}`);
 assert.deepEqual([...covered].sort(),[...documented].sort());
 assert.match(describeOperations(),/notes\.delete\(nid\) \[destructive\]/);
});
test('read-scope operations match the server read-token allowlist',()=>{
 const read=operationNames.filter(n=>operations[n].access==='read').sort();
 assert.deepEqual(read,['notes.get','notes.list','reports.get','search','tasks.list']);
 for(const n of read)assert.equal(operations[n].method,'GET');
});
test('planning validates and encodes parameters without I/O',()=>{
 assert.equal(planRequest('notes.list',{type:'journal',limit:5}).url,'/api/notes?type=journal&limit=5');
 assert.equal(planRequest('notes.version-restore',{nid:'a/b',savedAt:12}).url,'/api/notes/notes/a%2Fb/versions/12/restore');
 assert.equal(planRequest('day.versions',{date:'2026-11-16'}).url,'/api/day/versions?date=2026-11-16&section=tasks');
 assert.equal(planRequest('search',{q:'#tag "exact phrase"'}).url,'/api/search?q=%23tag+%22exact+phrase%22');
 assert.throws(()=>planRequest('tasks.list',{}),/Missing parameter date/);
 assert.throws(()=>planRequest('tasks.list',{date:'tomorrow'}),/YYYY-MM-DD/);
 assert.throws(()=>planRequest('notes.get',{nid:'x'}),/Unknown parameter nid/);
 assert.throws(()=>planRequest('notes.save',{}),/requires a body/);
 assert.throws(()=>planRequest('notes.index',{},{x:1}),/does not take a body/);
 assert.deepEqual(planRequest('notes.save',{},'{"id":"n1","content":"x"}').body,{id:'n1',content:'x'},'JSON-string body is decoded, not double-encoded');
 assert.deepEqual(planRequest('notes.save',{},JSON.stringify(JSON.stringify({id:'n1'}))).body,{id:'n1'},'double-encoded body is unwrapped');
 assert.deepEqual(planRequest('notes.save',{},{id:'n1'}).body,{id:'n1'});
 assert.throws(()=>planRequest('notes.save',{},'not json'),/Body must be JSON/);
 assert.throws(()=>planRequest('nope'),/Unknown Hawk API operation/);
});
const respond=(status,body,type='application/json')=>new Response(typeof body==='string'||body instanceof Uint8Array?body:JSON.stringify(body),{status,headers:{'content-type':type}});
async function withFetch(handler,fn){const original=globalThis.fetch;globalThis.fetch=handler;try{return await fn();}finally{globalThis.fetch=original;}}
test('requests send bearer token, method and JSON body',async()=>{
 let call;
 const plan=planRequest('day.tasks',{date:'2026-11-16',snapshot:'true'},{upsert:[{id:'t1',text:'X'}]});
 const response=await withFetch(async(url,o)=>{call={url:String(url),...o};return respond(200,{tasks:[]});},()=>executeRequest('https://h.test',plan,{token:'tok'}));
 assert.equal(call.url,'https://h.test/api/day/tasks?date=2026-11-16&snapshot=true');
 assert.equal(call.method,'POST');assert.equal(call.headers.authorization,'Bearer tok');
 assert.deepEqual(JSON.parse(call.body),{upsert:[{id:'t1',text:'X'}]});
 assert.deepEqual((await finishResult(plan,response)).body,{tasks:[]});
});
test('login and verify-password use the password but never return tokens',async()=>{
 let body;
 const plan=planRequest('auth.login',{scope:'read'});
 const response=await withFetch(async(_u,o)=>{body=JSON.parse(o.body);return respond(200,{success:true,token:'SECRET',scope:'read'});},()=>executeRequest('https://h.test',plan,{password:'pw'}));
 assert.deepEqual(body,{password:'pw',scope:'read'});
 const result=await finishResult(plan,response);
 assert.ok(!JSON.stringify(result).includes('SECRET'));assert.equal(result.body.scope,'read');
});
test('HTTP errors are structured; 409 returns server state',async()=>{
 const plan=planRequest('notes.save',{},{id:'n',content:'x',baseRev:1});
 const response=await withFetch(async()=>respond(409,{note:{id:'n',rev:3}}),()=>executeRequest('https://h.test',plan,{token:'t'}));
 const result=await finishResult(plan,response);
 assert.equal(result.status,'http_error');assert.equal(result.httpStatus,409);assert.equal(result.body.note.rev,3);assert.match(result.note,/do not retry/);
 const nf=planRequest('notes.get',{id:'x'});
 const r404=await withFetch(async()=>respond(404,{error:'Note not found'}),()=>executeRequest('https://h.test',nf,{token:'t'}));
 assert.equal((await finishResult(nf,r404)).error,'Note not found');
});
test('file upload sends raw bytes with required headers; downloads save without overwriting',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hawk-api-'));await writeFile(join(dir,'a.txt'),'hello');
 const plan=await loadSource(planRequest('files.upload',{inline:1}),dir,'a.txt');
 let call;
 await withFetch(async(url,o)=>{call={url:String(url),...o};return respond(200,{id:'f1',name:'a.txt'});},()=>executeRequest('https://h.test',plan,{token:'t'}));
 assert.match(call.url,/\/api\/files\?inline=1$/);assert.equal(call.headers['content-length'],'5');assert.equal(call.headers['x-file-name'],'a.txt');assert.equal(call.headers['content-type'],'text/plain');
 const get=planRequest('files.get',{id:'f1',range:'bytes=0-1'});let headers;
 const response=await withFetch(async(_u,o)=>{headers=o.headers;return respond(206,new Uint8Array([104,101]),'application/octet-stream');},()=>executeRequest('https://h.test',get,{token:'t'}));
 assert.equal(headers.range,'bytes=0-1');
 const saved=await finishResult(get,response,{cwd:dir,output:'out.bin'});
 assert.equal(saved.bytes,2);assert.equal(await readFile(join(dir,'out.bin'),'utf8'),'he');
 await assert.rejects(finishResult(get,response,{cwd:dir,output:'out.bin'}),/EEXIST/);
 const unsaved=await finishResult(get,response);assert.match(unsaved.hint,/path/);
});
test('admin import accepts a JSON file source',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hawk-api-'));await writeFile(join(dir,'e.json'),'{"entries":[]}');
 const plan=await loadSource(planRequest('admin.import'),dir,'e.json');assert.deepEqual(plan.body,{entries:[]});
 await assert.rejects(loadSource(planRequest('admin.import'),dir,undefined),/requires a body/);
});
test('/hawk api argument parsing',()=>{
 assert.deepEqual(parseApiArgs(['notes.list','type=journal','q=a=b','--file','out.json']),{operation:'notes.list',params:{type:'journal',q:'a=b'},body:undefined,path:'out.json'});
 assert.deepEqual(parseApiArgs(['files.public','id=f','--body','{"isPublic":true}']).body,{isPublic:true});
 assert.throws(()=>parseApiArgs(['x','--body','{']),/valid JSON/);
 assert.throws(()=>parseApiArgs(['x','oops']),/key=value/);
});

test('notes.save content gets clickable links; other operations are untouched',()=>{
 assert.equal(planRequest('notes.save',{},{id:'n',content:'go https://e.com/x now'}).body.content,'go <https://e.com/x> now');
 assert.deepEqual(planRequest('notes.save',{},{id:'n',title:'t'}).body,{id:'n',title:'t'});
 assert.deepEqual(planRequest('preferences.set',{},{note:'https://e.com/x'}).body,{note:'https://e.com/x'});
});
