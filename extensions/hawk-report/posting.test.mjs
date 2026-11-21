import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCommandArgs,parseRoute,postItem,resolveDate} from './posting.mjs';
import {createRequire} from 'node:module';
import {readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

test('local argument parser supports quotes, paths, escapes and empty arguments',()=>{
 assert.deepEqual(parseCommandArgs('  \t\n'),[]);
 assert.deepEqual(parseCommandArgs('note "An idea worth keeping" --title "Daily log"'),['note','An idea worth keeping','--title','Daily log']);
 assert.deepEqual(parseCommandArgs("file '/tmp/my document.pdf'"),['file','/tmp/my document.pdf']);
 assert.deepEqual(parseCommandArgs('note "" --title ""'),['note','','--title','']);
 assert.deepEqual(parseCommandArgs('note pre"two words"post'),['note','pretwo wordspost']);
 assert.deepEqual(parseCommandArgs(String.raw`file /tmp/my\ document.pdf`),['file','/tmp/my document.pdf']);
 assert.deepEqual(parseCommandArgs(String.raw`note "say \"hello\""`),['note','say "hello"']);
 assert.deepEqual(parseCommandArgs(String.raw`note 'literal \ backslash'`),['note',String.raw`literal \ backslash`]);
 assert.deepEqual(parseCommandArgs('task "First\nSecond" --date tomorrow'),['task','First\nSecond','--date','tomorrow']);
 assert.deepEqual(parseCommandArgs('note "$HOME $(echo unsafe) `id`"'),['note','$HOME $(echo unsafe) `id`']);
 assert.throws(()=>parseCommandArgs('note "unfinished'),/Unclosed quote/);
 assert.throws(()=>parseCommandArgs("file 'unfinished"),/Unclosed quote/);
 assert.throws(()=>parseCommandArgs('note trailing'+String.fromCharCode(92)),/Trailing backslash/);
 const route=parseRoute(parseCommandArgs('journal --file "my report.md" --date yesterday --title "Work report"'));
 assert.equal(route.file,'my report.md');assert.equal(route.title,'Work report');
 assert.equal(parseRoute(parseCommandArgs('note -- "--literal option"')).text,'--literal option');
});

test('/hawk opens its guide and rejects malformed input without authentication or uploads',async()=>{
 const releases=join(homedir(),'.pi/agent/install/releases');
 const root=process.env.PI_NODE_MODULES??join(releases,readdirSync(releases).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).at(-1),'node_modules');
 const require=createRequire(`${root}/jiti/package.json`);
 const {createJiti}=require('jiti');
 const jiti=createJiti(import.meta.url,{moduleCache:false,interopDefault:false,alias:{typebox:require.resolve('typebox')}});
 const {default:extension}=await jiti.import('./index.ts');
 const commands=new Map(),notices=[],tools=new Map();let selections=0;
 const pi={on(){},registerTool:tool=>tools.set(tool.name,tool),registerCommand:(name,command)=>commands.set(name,command)};
 extension(pi);
 const ctx={ui:{setStatus(){},select:async()=>{selections++;return undefined;},notify:(...args)=>notices.push(args)}};
 const handler=commands.get('hawk').handler;
 await handler('',ctx);
 assert.equal(selections,1);assert.deepEqual(notices,[]);
 await handler('note "unfinished',ctx);
 assert.match(notices.at(-1)[0],/Unclosed quote/);assert.equal(notices.at(-1)[1],'warning');
 await handler('note --title',ctx);
 assert.match(notices.at(-1)[0],/Missing value/);
 await handler('help',ctx);
 assert.match(notices.at(-1)[0],/^\/hawk note/);
 assert.equal(selections,1);
 // Validation and cancelled guided checks must never reach Keychain/network.
 await handler('check not-a-date',ctx);
 assert.match(notices.at(-1)[0],/check failed at date validation/);
 const result=await tools.get('hawk').execute('test',{action:'check',date:'not-a-date'},undefined,undefined,ctx);
 assert.equal(result.isError,true);
 assert.equal(result.details.stage,'date validation');
 assert.match(result.content[0].text,/No report was uploaded/);
 assert.ok(!result.content[0].text.includes('not-a-date'));
 ctx.ui.select=async(title,options)=>title.includes('What would')?'Check report on Hawk (read-only)':undefined;
 await handler('',ctx);
 assert.equal(notices.length,4);
});

test('direct routes accept options, aliases and unclassified text invokes guide',()=>{
 assert.equal(parseRoute(['check','today']).route,'check');
 assert.equal(parseRoute(['check','--date','2026-11-16']).date,'2026-11-16');
 assert.equal(parseRoute(['tasks','Call bank','--date','2026-11-16']).route,'task');
 assert.equal(parseRoute(['note','Hello','--title','Greeting']).title,'Greeting');
 assert.equal(parseRoute(['some','unclassified','text']).route,null);
 assert.equal(parseRoute([]).route,null);
 assert.throws(()=>parseRoute(['note','--oops']),/Unknown/);
 assert.throws(()=>parseRoute(['task','--date']),/Missing/);
 assert.equal(resolveDate('2026-11-16'),'2026-11-16');
 assert.throws(()=>resolveDate('2026-02-30'));
});
async function capture(item,verify){
 const original=globalThis.fetch;let call;
 globalThis.fetch=async(url,options)=>{call={url:String(url),...options};return new Response('{"success":true}');};
 try{await postItem('https://example.test','token',item);verify(call);}finally{globalThis.fetch=original;}
}
test('undated notes are private and separate from journal notes',async()=>{
 await capture({route:'note',title:'Title',content:'Body'},c=>{const b=JSON.parse(c.body);assert.equal(b.isPublic,false);assert.equal(b.day,undefined);assert.equal(b.content,'Body');assert.match(c.url,/api\/notes\/notes$/);});
 await capture({route:'journal',title:'Title',content:'Body',date:'2026-11-16'},c=>assert.equal(JSON.parse(c.body).day,'2026-11-16'));
});
test('tasks merge new entries without replacing the day',async()=>{
 await capture({route:'task',content:'- [ ] First\n- Second',date:'2026-11-16',time:'09:30'},c=>{
  assert.match(c.url,/api\/day\/tasks\?date=2026-11-16/);const b=JSON.parse(c.body);
  assert.deepEqual(b.upsert.map(t=>t.text),['First','Second']);assert.equal(b.upsert[0].done,false);assert.equal(b.upsert[0].time,'09:30');assert.equal(b.remove,undefined);
 });
 await assert.rejects(postItem('https://example.test','token',{route:'task',content:'X',date:'2026-11-16',time:'25:00'}),/HH:MM/);
});
test('notepad creates an undated private note in the notes collection',async()=>{
 await capture({route:'notepad',title:'Pad',content:'# Text'},c=>{
  assert.match(c.url,/api\/notes\/notes$/);const b=JSON.parse(c.body);assert.equal(b.content,'# Text');assert.equal(b.isPublic,false);assert.equal(b.baseRev,0);assert.equal(b.day,undefined);assert.equal(b.snapshot,true);
 });
});
test('file upload uses raw bytes and required headers',async()=>{
 await capture({route:'file',name:'hello world.txt',mime:'text/plain',bytes:Buffer.from('abc')},c=>{
  assert.match(c.url,/api\/files$/);assert.equal(c.headers['content-length'],'3');assert.equal(c.headers['x-file-name'],'hello%20world.txt');assert.equal(c.body.toString(),'abc');assert.equal(c.headers.authorization,'Bearer token');
 });
});
test('file server failures surface without retry or duplicate upload',async()=>{
 const original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;return new Response('',{status:503});};
 try{await assert.rejects(postItem('https://example.test','token',{route:'file',name:'a.txt',bytes:Buffer.from('a')}),/HTTP 503/);assert.equal(calls,1);}finally{globalThis.fetch=original;}
});
test('empty or invalid posts are blocked before sending',async()=>{
 await assert.rejects(postItem('https://example.test','token',{route:'note',content:''}),/Content/);
 await assert.rejects(postItem('https://example.test','token',{route:'journal',content:'x',date:'bad'}),/YYYY-MM-DD/);
});
