// Hawk's editor does not linkify bare URLs when it loads Markdown, so wrap them as
// CommonMark autolinks (<url>) before posting. Fenced code, inline code, existing
// links/images, autolinks/HTML and reference definitions are left untouched.
// Idempotent: already-wrapped URLs are skipped.
const INLINE=/(`+)[^`]*?\1|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]*>|(https?:\/\/[^\s<>`]+)/g;
const trimUrl=url=>{
 let end=url.length;
 for(;;){
  const c=url[end-1];
  if(/[.,;:!?'"*_~]/.test(c)){end--;continue;}
  if(c===')'&&(url.slice(0,end).match(/\(/g)??[]).length<(url.slice(0,end).match(/\)/g)??[]).length){end--;continue;}
  break;
 }
 return [url.slice(0,end),url.slice(end)];
};
const linkifyChunk=text=>text.split('\n').map(line=>/^\s{0,3}\[[^\]]+\]:\s/.test(line)?line:line.replace(INLINE,(m,_tick,url)=>{
 if(!url)return m;
 const [link,rest]=trimUrl(url);
 return link.length>'https://'.length?`<${link}>${rest}`:m;
})).join('\n');
export function linkifyMarkdown(text){
 if(typeof text!=='string'||!/https?:\/\//.test(text))return text;
 const out=[];let chunk=[],fence=null;
 const flush=()=>{if(chunk.length)out.push(linkifyChunk(chunk.join('\n')));chunk=[];};
 for(const line of text.split('\n')){
  const m=line.match(/^\s{0,3}(`{3,}|~{3,})/);
  if(fence){out.push(line);if(m&&m[1][0]===fence[0]&&m[1].length>=fence.length)fence=null;continue;}
  if(m){flush();fence=m[1];out.push(line);continue;}
  chunk.push(line);
 }
 flush();
 return out.join('\n');
}

export async function request(base,path,token,body,signal) {
  const r=await fetch(new URL(path,base),{method:body===undefined?'GET':'POST',redirect:'error',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
  if(r.status===404&&body===undefined)return null;
  if(!r.ok)throw Object.assign(new Error(`Hawk API returned HTTP ${r.status}`),{httpStatus:r.status});
  return r.json();
}
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
export const userName = () => userInfo().username;
const slug = s => s.normalize('NFKD').replace(/[^\w]+/g,'-').replace(/^-|-$/g,'').toLowerCase();
export const noteId = (day, user=userName()) => `pi-report-${slug(user)}-${day}`;
export const noteTitle = (day, user=userName()) => { const [y,m,d]=day.split('-'); return `${user} - ${d}.${m}.${y.slice(2)}`; };
const diagnosticStages=new Set(['date validation','local publication state','Keychain credential lookup','Hawk login','notes index lookup','report note lookup']);
const safeCodes=new Set(['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOENT','EACCES','EPERM','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE']);
export class HawkDiagnosticError extends Error {
  constructor(stage,reason){super(`Hawk report check failed at ${stage}: ${reason}. No report was uploaded.`);this.stage=stage;}
}
// Never forward raw messages, stderr, stdout, response bodies, URLs or stacks.
export async function diagnosticStage(stage,action){
  if(!diagnosticStages.has(stage))throw new Error('Unknown diagnostic stage');
  try{return await action();}catch(error){
    if(error instanceof HawkDiagnosticError)throw error;
    let reason='unexpected error (details withheld)';
    if(stage==='date validation')reason='use today, yesterday or a non-future YYYY-MM-DD';
    else if(Number.isInteger(error?.httpStatus)&&error.httpStatus>=100&&error.httpStatus<=599)reason=`HTTP ${error.httpStatus}`;
    else if(error?.name==='AbortError')reason='operation cancelled';
    else if(error?.name==='TimeoutError'||error?.killed===true)reason='operation timed out or was terminated';
    else if(stage==='Keychain credential lookup'&&Number.isInteger(error?.code))reason=`Keychain command exited with code ${error.code}`;
    else if(safeCodes.has(error?.code))reason=error.code;
    else if(safeCodes.has(error?.cause?.code))reason=error.cause.code;
    else if(error instanceof SyntaxError)reason='response or local state was not valid JSON';
    else if(error?.code==='HAWK_INVALID_RESPONSE')reason='unexpected response format';
    throw new HawkDiagnosticError(stage,reason);
  }
}
export function reportCheckFailure(error){
  const known=error instanceof HawkDiagnosticError;
  return {status:'failed',action:'check',stage:known?error.stage:'unknown',
    message:known?error.message:'Hawk report check failed at an unknown stage. No report was uploaded.'};
}
// Read-only diagnostics: return metadata, never report bodies or credentials.
export async function checkReport(base,token,day,signal,user=userName(),recordedIds=[]) {
  const index=await diagnosticStage('notes index lookup',async()=>{
    const result=await request(base,'/api/notes/index',token,undefined,signal);
    if(!Array.isArray(result)||result.some(n=>!n||typeof n.id!=='string'))throw Object.assign(new Error('Invalid Hawk notes index'),{code:'HAWK_INVALID_RESPONSE'});
    return result;
  });
  const prefix=noteId(day,user)+'-replacement-';
  const ids=[...new Set([noteId(day,user),`pi-report-${day}`,...recordedIds,...index.filter(n=>n.id.startsWith(prefix)).map(n=>n.id)])];
  const notes=[];
  for(const id of ids){
    const note=await diagnosticStage('report note lookup',async()=>{
      const result=await request(base,`/api/notes/notes/${encodeURIComponent(id)}`,token,undefined,signal);
      if(result!==null&&(result?.id!==id||typeof result?.content!=='string'))throw Object.assign(new Error('Invalid Hawk note response'),{code:'HAWK_INVALID_RESPONSE'});
      return result;
    });
    const meta=index.find(n=>n.id===id);
    const issues=[];
    if(!note)issues.push('missing');
    else {
      if(note.deletedAt)issues.push('trashed');
      if(note.day!==day)issues.push('wrong_date');
      if(!meta)issues.push('not_indexed');
      else if(meta.deletedAt||meta.day!==day)issues.push('index_mismatch');
      if(!note.content.trim())issues.push('empty');
    }
    notes.push({id,status:issues.length?issues.join(', '):'visible',found:!!note,indexed:!!meta,
      ...(note?{title:note.title,day:note.day??null,trashed:!!note.deletedAt,contentBytes:Buffer.byteLength(note.content)}:{})});
  }
  return {status:'checked',action:'check',date:day,origin:base,notes};
}
export function formatReportCheck(result){
  return [`Hawk report check · ${result.date}`,result.origin,...result.notes.map(n=>
    `${n.id}: ${n.status}${n.found?`\n  ${n.title} · date: ${n.day??'none'} · ${n.contentBytes} bytes`:''}`),
    'Read-only: no report was generated, uploaded or restored.'].join('\n');
}
// Manual publishing may create a replacement; never restore a trashed note.
// Discover replacements remotely so snapshots/final reports and other Pi sessions
// reuse the same active note, including after an upload response was lost.
export async function publish(base,token,day,content,signal,user=userName(),{manual=false}={}) {
  if(!content.trim()||Buffer.byteLength(content)>50000)throw new Error('Report is empty or too large');
  const canonical=noteId(day,user),prefix=canonical+'-replacement-';
  let id=canonical,existing=await request(base,`/api/notes/notes/${id}`,token,undefined,signal);
  if(existing?.deletedAt){
    const index=await request(base,'/api/notes/index',token,undefined,signal);
    if(!Array.isArray(index))throw new Error('Invalid Hawk notes index');
    const candidates=index.filter(n=>typeof n?.id==='string'&&n.id.startsWith(prefix)&&n.day===day&&!n.deletedAt)
      .sort((a,b)=>(b.createdAt??0)-(a.createdAt??0)||a.id.localeCompare(b.id));
    let active;
    for(const candidate of candidates){
      const note=await request(base,`/api/notes/notes/${encodeURIComponent(candidate.id)}`,token,undefined,signal);
      if(note&&!note.deletedAt&&note.day===day){active=note;id=candidate.id;break;}
    }
    if(!active&&!manual)return {id:canonical,existing:true,skipped:true,status:'trashed'};
    existing=active;
    if(!active)id=prefix+randomUUID();
  }
  const baseRev=existing?(existing.rev??existing.note?.rev??existing.revision??0):0;
  await request(base,'/api/notes/notes',token,{id,title:noteTitle(day,user),day,content:linkifyMarkdown(content),isPublic:false,baseRev,snapshot:true},signal);
  return {id,existing:!!existing,replacement:id!==canonical};
}
