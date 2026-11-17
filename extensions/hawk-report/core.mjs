export async function request(base,path,token,body,signal) {
  const r=await fetch(new URL(path,base),{method:body===undefined?'GET':'POST',redirect:'error',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
  if(r.status===404&&body===undefined)return null;
  if(!r.ok)throw new Error(`Hawk API returned HTTP ${r.status}`);
  return r.json();
}
import {userInfo} from 'node:os';
export const userName = () => userInfo().username;
const slug = s => s.normalize('NFKD').replace(/[^\w]+/g,'-').replace(/^-|-$/g,'').toLowerCase();
export const noteId = (day, user=userName()) => `pi-report-${slug(user)}-${day}`;
export const noteTitle = (day, user=userName()) => { const [y,m,d]=day.split('-'); return `${user} - ${d}.${m}.${y.slice(2)}`; };
// Read-only diagnostics: return metadata, never report bodies or credentials.
export async function checkReport(base,token,day,signal,user=userName(),recordedIds=[]) {
  const index=await request(base,'/api/notes/index',token,undefined,signal);
  if(!Array.isArray(index))throw new Error('Invalid Hawk notes index');
  const ids=[...new Set([noteId(day,user),`pi-report-${day}`,...recordedIds])];
  const notes=[];
  for(const id of ids){
    const note=await request(base,`/api/notes/notes/${encodeURIComponent(id)}`,token,undefined,signal);
    const meta=index.find(n=>n.id===id);
    if(note!==null&&(note.id!==id||typeof note.content!=='string'))throw new Error('Invalid Hawk note response');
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
// One note per user per day. Always replace: Hawk keeps note history.
export async function publish(base,token,day,content,signal,user=userName()) {
  if(!content.trim()||Buffer.byteLength(content)>50000)throw new Error('Report is empty or too large');
  const id=noteId(day,user),existing=await request(base,`/api/notes/notes/${id}`,token,undefined,signal);
  const baseRev=existing?(existing.rev??existing.note?.rev??existing.revision??0):0;
  await request(base,'/api/notes/notes',token,{id,title:noteTitle(day,user),day,content,isPublic:false,baseRev,snapshot:true},signal);
  return {id,existing:!!existing};
}
