import {readFile,writeFile,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {resolve,join,basename,extname} from 'node:path';
import {linkifyMarkdown} from './core.mjs';

// Complete catalog of the Hawk HTTP API (docs/api.md in pnettto/hawk).
// access: public = no token, read = read-scope token suffices, full = full token.
// effect: read = no server state change, write = changes state, destructive =
// permanent deletion or wholesale replacement. Path params use {name}; every
// other declared param becomes a query parameter. `source` marks operations that
// read their request from a host file (`path`); otherwise `path` saves output.
const op=(method,path,o={})=>({method,path,access:'full',effect:method==='GET'?'read':'write',query:[],required:[],body:false,response:'json',...o});
export const operations={
 'auth.login':op('POST','/api/login',{access:'public',effect:'read',query:[],params:['scope'],password:true,summary:'Validate the Keychain password and report the token scope (token never returned)'}),
 'auth.check':op('GET','/api/auth-check',{summary:'Whether the current full token is accepted'}),
 'auth.logout':op('GET','/api/logout',{access:'public',summary:'Clear the browser cookie (tokens stay valid)'}),
 'auth.verify-password':op('POST','/api/verify-password',{effect:'read',password:true,summary:'Check the Keychain password without starting a session'}),

 'notes.list':op('GET','/api/notes',{access:'read',query:['type','date','q','limit'],summary:'List notes newest first (type notepad|note|journal, date, q, limit 1–200)'}),
 'notes.get':op('GET','/api/notes/{id}',{access:'read',summary:'One note with content (read model)'}),
 'tasks.list':op('GET','/api/tasks',{access:'read',query:['date'],required:['date'],summary:'Tasks of a day in display order'}),
 'reports.get':op('GET','/api/reports/{date}',{access:'read',query:['user'],summary:'Active Pi report for a day'}),
 'search':op('GET','/api/search',{access:'read',query:['q','kind','limit'],required:['q'],summary:'Search notes and tasks (kind all|notes|tasks, limit 1–100)'}),

 'notes.save':op('POST','/api/notes/notes',{body:true,summary:'Create/update a note: body {id,title?,content?,day?,dayOrder?,source?,createdAt?,isPublic?,hidden?,baseRev?,snapshot?}'}),
 'notes.raw':op('GET','/api/notes/notes/{nid}',{summary:'Stored note (raw, ms timestamps, rev)'}),
 'notes.delete':op('DELETE','/api/notes/notes/{nid}',{effect:'destructive',summary:'Permanently delete a note'}),
 'notes.trash':op('POST','/api/notes/notes/{nid}/trash',{summary:'Move a note to the trash'}),
 'notes.restore':op('POST','/api/notes/notes/{nid}/restore',{summary:'Restore a note from the trash'}),
 'notes.empty-trash':op('DELETE','/api/notes/trash',{effect:'destructive',summary:'Permanently delete every trashed note'}),
 'notes.index':op('GET','/api/notes/index',{summary:'Metadata for every note, trash included'}),
 'notes.days':op('GET','/api/notes/days',{query:['start','end'],required:['start','end'],summary:'Full journal notes with day in range'}),
 'notes.versions':op('GET','/api/notes/notes/{nid}/versions',{summary:'Version history of a note'}),
 'notes.version':op('GET','/api/notes/notes/{nid}/versions/{savedAt}',{summary:'One saved version of a note'}),
 'notes.version-restore':op('POST','/api/notes/notes/{nid}/versions/{savedAt}/restore',{summary:'Restore a note to a saved version'}),

 'day.get':op('GET','/api/day',{query:['date'],required:['date'],summary:'Day log, internal task shape'}),
 'day.range':op('GET','/api/range',{query:['start','end'],required:['start','end'],summary:'Day logs for a date range'}),
 'day.tasks':op('POST','/api/day/tasks',{query:['date','snapshot'],required:['date'],body:true,summary:'Upsert/remove tasks: body {upsert?:[{id,text?,done?,time?,comment?,parentId?,order?}],remove?:[id]}'}),
 'day.tasks-move':op('POST','/api/day/tasks/move',{body:true,summary:'Move tasks: body {from,to,ids,orders?}'}),
 'day.set':op('POST','/api/day',{query:['date'],required:['date'],body:true,effect:'destructive',response:'text',summary:'Legacy: replace a whole day log with the body'}),
 'day.versions':op('GET','/api/day/versions',{query:['date','section','note'],required:['date'],defaults:{section:'tasks'},summary:'Version history of a day (section=tasks)'}),
 'day.version':op('GET','/api/day/versions/one',{query:['date','section','note','savedAt'],required:['date','savedAt'],defaults:{section:'tasks'},summary:'One saved version of a day'}),
 'day.version-restore':op('POST','/api/day/versions/restore',{query:['date','section','note','savedAt'],required:['date','savedAt'],defaults:{section:'tasks'},summary:'Restore a day to a saved version'}),

 'files.list':op('GET','/api/files',{summary:'Metadata for every uploaded file'}),
 'files.upload':op('POST','/api/files',{query:['inline'],params:['name'],source:'bytes',summary:'Upload the host file at path (name?, inline=1?)'}),
 'files.get':op('GET','/api/files/{id}',{query:['download'],params:['range'],response:'binary',summary:'Download file bytes (save with path; range optional)'}),
 'files.rename':op('POST','/api/files/{id}',{body:true,summary:'Rename: body {name}'}),
 'files.public':op('POST','/api/files/{id}/public',{body:true,summary:'Share flag: body {isPublic}'}),
 'files.delete':op('DELETE','/api/files/{id}',{effect:'destructive',summary:'Delete a file'}),
 'files.delete-many':op('POST','/api/files/delete',{body:true,effect:'destructive',summary:'Delete files: body {ids}'}),
 'files.migrate':op('POST','/api/files/migrate',{query:['limit'],summary:'Migrate files to R2 storage (limit 1–50)'}),

 'public.note':op('GET','/api/public/notes/{nid}',{access:'public',summary:'A public note (no auth)'}),
 'public.file':op('GET','/api/public/files/{id}',{access:'public',query:['download'],response:'binary',summary:'A public file (no auth)'}),
 'public.collection':op('GET','/api/public/collections/{cid}',{access:'public',summary:'Legacy public collection'}),
 'shared.note':op('GET','/shared/{nid}',{access:'public',response:'binary',summary:'HTML page of a public note'}),
 'shared.collection':op('GET','/shared/collection/{cid}',{access:'public',response:'binary',summary:'Legacy HTML collection page'}),

 'preferences.get':op('GET','/api/preferences',{summary:'Preferences object'}),
 'preferences.set':op('POST','/api/preferences',{body:true,summary:'Merge a partial preferences object'}),
 'pomodoro.get':op('GET','/api/pomodoro',{summary:'Pomodoro timer state'}),
 'pomodoro.set':op('POST','/api/pomodoro',{body:true,summary:'Save timer: body {state,rev?,claim?}'}),

 'admin.export':op('GET','/api/admin/export',{query:['limit','cursor'],summary:'Export a page of raw entries (limit 1–2000, cursor)'}),
 'admin.import':op('POST','/api/admin/import',{body:true,source:'json',effect:'destructive',summary:'Import raw entries: body {entries}, or JSON from path'}),
};
export const operationNames=Object.keys(operations);
for(const o of Object.values(operations))o.pathParams=[...o.path.matchAll(/\{(\w+)\}/g)].map(m=>m[1]);

// Compact signature list for tool descriptions and /hawk api help.
export function describeOperations(){
 return operationNames.map(name=>{
  const o=operations[name],args=[...o.pathParams,...o.query.map(q=>o.required.includes(q)?q:q+'?'),...(o.params??[]).map(p=>p+'?')];
  return `${name}(${args.join(',')})${o.body?' +body':''}${o.effect==='destructive'?' [destructive]':o.effect==='write'?' [write]':''}`;
 }).join('; ');
}

const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT=50000;
const textual=type=>/^(text\/|application\/(json|xml|javascript|x-ndjson)|image\/svg)/.test(type??'');

// Validates params, builds the request URL and summarizes the effect. No I/O.
// Tool callers may pass the JSON body as a string; sending it as-is would
// double-encode it (the server then sees a JSON string, e.g. "Missing ID").
// Some callers encode it more than once, so unwrap a few layers.
const decodeBody=body=>{
 for(let i=0;i<3&&typeof body==='string';i++){
  try{body=JSON.parse(body);}catch{throw new Error('Body must be JSON (an object or array, or a string containing one)');}
 }
 if(typeof body==='string')throw new Error('Body must be a JSON object or array, not a string');
 return body;
};

export function planRequest(name,params={},rawBody){
 let body=decodeBody(rawBody);
 // Note bodies are Markdown: make bare URLs clickable (shown in the approval too).
 if(name==='notes.save'&&typeof body?.content==='string')body={...body,content:linkifyMarkdown(body.content)};
 const o=operations[name];
 if(!o)throw new Error(`Unknown Hawk API operation ${name}`);
 const values={...(o.defaults??{}),...params};
 const allowed=new Set([...o.pathParams,...o.query,...(o.params??[])]);
 for(const key of Object.keys(params))if(!allowed.has(key))throw new Error(`Unknown parameter ${key} for ${name}`);
 for(const key of [...o.pathParams,...o.required])if(values[key]===undefined||values[key]==='')throw new Error(`Missing parameter ${key} for ${name}`);
 for(const key of ['date','start','end'])if(values[key]!==undefined&&allowed.has(key)&&!DATE_RE.test(String(values[key])))throw new Error(`${key} must be YYYY-MM-DD`);
 if(body!==undefined&&!o.body&&o.source!=='json')throw new Error(`${name} does not take a body`);
 if(o.body&&o.source!=='json'&&body===undefined)throw new Error(`${name} requires a body`);
 const path=o.path.replace(/\{(\w+)\}/g,(_,k)=>encodeURIComponent(String(values[k])));
 const search=new URLSearchParams();
 for(const key of o.query)if(values[key]!==undefined&&values[key]!=='')search.set(key,String(values[key]));
 const qs=search.toString();
 return {name,op:o,url:path+(qs?'?'+qs:''),values,body};
}

export function hostPath(cwd,p){return resolve(cwd,p.startsWith('~/')?join(homedir(),p.slice(2)):p);}

const mimeOf=p=>({'.html':'text/html','.md':'text/markdown','.txt':'text/plain','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml','.json':'application/json','.csv':'text/csv','.zip':'application/zip'})[extname(p).toLowerCase()]??'application/octet-stream';

// Loads request bytes for file-sourced operations. Called before approval so the
// confirmation shows what will be sent.
export async function loadSource(plan,cwd,path){
 const {op}=plan;
 if(op.source==='bytes'){
  if(!path)throw new Error('A host file path is required');
  const file=hostPath(cwd,path),info=await stat(file);
  if(!info.isFile()||info.size>100*1024*1024)throw new Error('File must be at most 100 MB');
  return {...plan,file,bytes:await readFile(file),mime:mimeOf(file),fileName:plan.values.name??basename(file)};
 }
 if(op.source==='json'&&path){
  if(plan.body!==undefined)throw new Error('Supply a body or a JSON file path, not both');
  const file=hostPath(cwd,path);
  return {...plan,file,body:JSON.parse(await readFile(file,'utf8'))};
 }
 if(op.source==='json'&&plan.body===undefined)throw new Error(`${plan.name} requires a body or a JSON file path`);
 return plan;
}

export function describePlan(plan,output){
 const {op}=plan;
 const lines=[`${op.method} ${plan.url}`];
 if(plan.file&&op.source)lines.push(`from ${plan.file}${plan.bytes?` · ${plan.bytes.byteLength} bytes`:''}`);
 if(plan.body!==undefined){const text=JSON.stringify(plan.body,null,1);lines.push(text.length>600?text.slice(0,600)+'…':text);}
 if(output)lines.push(`save response to ${output}`);
 if(op.effect==='destructive')lines.push('This permanently changes Hawk data and cannot be undone from Pi.');
 return lines.join('\n');
}

// Performs the request. HTTP errors become structured results rather than
// exceptions so the caller sees e.g. 409 conflict state; network errors throw.
export async function executeRequest(base,plan,{token,password,signal}={}){
 const {op}=plan;
 const headers={};
 if(token)headers.authorization=`Bearer ${token}`;
 let body;
 if(op.source==='bytes'){
  headers['content-type']=plan.mime;headers['content-length']=String(plan.bytes.byteLength);headers['x-file-name']=encodeURIComponent(plan.fileName);body=plan.bytes;
 }else if(op.password){
  headers['content-type']='application/json';body=JSON.stringify({password,...(plan.values.scope?{scope:plan.values.scope}:{})});
 }else if(plan.body!==undefined){
  headers['content-type']='application/json';body=JSON.stringify(plan.body);
 }
 if(plan.values.range)headers.range=String(plan.values.range);
 const timeout=AbortSignal.timeout(op.source==='bytes'||op.response==='binary'?120000:30000);
 const r=await fetch(new URL(plan.url,base),{method:op.method,redirect:'error',headers,...(body!==undefined?{body}:{}),signal:signal?AbortSignal.any([signal,timeout]):timeout});
 const type=r.headers.get('content-type')?.split(';')[0]??'';
 const bytes=Buffer.from(await r.arrayBuffer());
 let data;
 if(type==='application/json'){try{data=JSON.parse(bytes.toString('utf8'));}catch{data=undefined;}}
 if(plan.name==='auth.login'){
  // Never surface tokens.
  if(data&&typeof data==='object')data={success:!!data.success,scope:data.scope??(data.token?'full':undefined),...(data.error?{error:data.error}:{})};
 }
 return {ok:r.ok,httpStatus:r.status,contentType:type,bytes,data};
}

// Turns a response into a tool-friendly result, optionally writing it to a new
// host file (never overwrites).
export async function finishResult(plan,response,{cwd,output}={}){
 const {op}=plan;
 const result={status:response.ok?'ok':'http_error',operation:plan.name,httpStatus:response.httpStatus};
 if(!response.ok){
  const error=typeof response.data?.error==='string'?response.data.error.slice(0,300):undefined;
  if(error)result.error=error;
  if(response.httpStatus===409&&response.data)result.body=response.data;
  if(op.effect!=='read')result.note='Write rejected or uncertain; do not retry automatically.';
  return result;
 }
 if(output){
  const file=hostPath(cwd,output);
  await writeFile(file,response.bytes,{flag:'wx'});
  return {...result,savedTo:file,bytes:response.bytes.byteLength,contentType:response.contentType};
 }
 if(response.data!==undefined){
  const text=JSON.stringify(response.data);
  if(text.length<=MAX_TEXT)return {...result,body:response.data};
  return {...result,truncated:true,bytes:response.bytes.byteLength,preview:text.slice(0,MAX_TEXT),hint:'Response truncated; pass path to save the full response to a host file.'};
 }
 if(textual(response.contentType)||op.response==='text'){
  const text=response.bytes.toString('utf8');
  return {...result,contentType:response.contentType,text:text.slice(0,MAX_TEXT),...(text.length>MAX_TEXT?{truncated:true}:{})};
 }
 return {...result,contentType:response.contentType,bytes:response.bytes.byteLength,hint:'Binary response; pass path to save it to a host file.'};
}

// /hawk api <operation> [key=value ...] [--body JSON] [--file path]
export function parseApiArgs(args){
 const [name,...rest]=args;
 const result={operation:name,params:{},body:undefined,path:undefined};
 for(let i=0;i<rest.length;i++){
  const a=rest[i];
  if(a==='--body'||a==='--file'){
   if(rest[i+1]===undefined)throw new Error(`Missing value for ${a}`);
   if(a==='--body'){try{result.body=JSON.parse(rest[++i]);}catch{throw new Error('--body must be valid JSON');}}
   else result.path=rest[++i];
  }else if(a.startsWith('--'))throw new Error(`Unknown option ${a}`);
  else {const eq=a.indexOf('=');if(eq<1)throw new Error(`Expected key=value, got ${a}`);result.params[a.slice(0,eq)]=a.slice(eq+1);}
 }
 return result;
}

export function formatApiResult(result){
 const head=`Hawk API · ${result.operation} · ${result.status}${result.httpStatus?' '+result.httpStatus:''}`;
 const {status,operation,httpStatus,...rest}=result;
 const text=JSON.stringify(rest,null,2);
 return `${head}\n${text.length>8000?text.slice(0,8000)+'\n…':text}`;
}
