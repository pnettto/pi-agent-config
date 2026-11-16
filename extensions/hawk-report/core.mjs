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
// One note per user per day. Always replace: Hawk keeps note history.
export async function publish(base,token,day,content,signal,user=userName()) {
  if(!content.trim()||Buffer.byteLength(content)>50000)throw new Error('Report is empty or too large');
  const id=noteId(day,user),existing=await request(base,`/api/notes/notes/${id}`,token,undefined,signal);
  const baseRev=existing?(existing.rev??existing.note?.rev??existing.revision??0):0;
  await request(base,'/api/notes/notes',token,{id,title:noteTitle(day,user),day,content,isPublic:false,baseRev,snapshot:true},signal);
  return {id,existing:!!existing};
}
