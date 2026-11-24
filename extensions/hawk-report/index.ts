import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {Type} from 'typebox';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { claim, dayKey, readState, saveState, yesterday } from '../shared/report-state.mjs';
import { publish, request, checkReport, formatReportCheck, diagnosticStage, reportCheckFailure } from './core.mjs';
import {parseCommandArgs,parseRoute,resolveDate} from './posting.mjs';
import {sendHawk} from './manual.mjs';
import {panelUi,withPanelDialogs} from '../shared/dialogs.ts';
import {notePermPrompt,permAllows,PERMS_HINT,registerPermItems} from '../shared/perms.ts';
import {operations,operationNames,describeOperations,planRequest,loadSource,describePlan,executeRequest,finishResult,parseApiArgs,formatApiResult} from './api.mjs';

const exec=promisify(execFile),stateDir=join(homedir(),'.pi','agent','hawk-reports'),base='https://hawk.pnetto.store';
const labels={'Private note':'note','Journal note (dated)':'journal','Daily task(s)':'task','Upload file':'file','Notepad note (undated)':'notepad','Pi report':'report','Check report on Hawk (read-only)':'check','Posting status':'status','Hawk API operation (advanced)':'api'};
const help='/hawk note|journal|task|file|notepad|report|check|status [text/path] [--date YYYY-MM-DD] [--title "Title"] [--file path] [--time HH:MM]\n/hawk api <operation> [key=value ...] [--body JSON] [--file path]  (/hawk api help lists operations)';

export default function(pi:ExtensionAPI){
 // Session grants (/perms hawk, hawk:writes, hawk:destructive) skip the write confirmations below.
 registerPermItems('hawk',[{id:'writes',label:'posts, uploads and API writes'},{id:'destructive',label:'destructive API calls'}]);
 let running=false,stopped=false,lastAttempt=0;
 let controller:AbortController|undefined,pending:Promise<any>|undefined;
 const login=async(signal:AbortSignal,diagnostics=false)=>{
  const step=diagnostics?diagnosticStage:async(_stage:string,fn:()=>Promise<any>)=>fn();
  const credential=await step('Keychain credential lookup',()=>exec('/usr/bin/security',['find-generic-password','-a',userInfo().username,'-s','pi-hawk-password','-w'],{timeout:30000,signal}));
  return step('Hawk login',async()=>{
   const auth=await request(base,'/api/login',undefined,{password:credential.stdout.replace(/\n$/,'')},signal);
   if(typeof auth?.token!=='string'||!auth.token)throw Object.assign(new Error('No Hawk token'),{code:'HAWK_INVALID_RESPONSE'});
   return auth.token;
  });
 };
 // Generic API calls cache tokens per scope for the session (Hawk tokens do not
 // expire); a 401 drops the cached token and retries once, which is safe because
 // the request was rejected before processing. Tokens/passwords never leave memory.
 const tokens=new Map<string,string>();
 const keychain=async(signal:AbortSignal)=>(await exec('/usr/bin/security',['find-generic-password','-a',userInfo().username,'-s','pi-hawk-password','-w'],{timeout:30000,signal})).stdout.replace(/\n$/,'');
 const apiToken=async(scope:'read'|'full',signal:AbortSignal)=>{
  const cached=tokens.get(scope);if(cached)return cached;
  const auth=await request(base,'/api/login',undefined,{password:await keychain(signal),...(scope==='read'?{scope:'read'}:{})},signal);
  if(typeof auth?.token!=='string'||!auth.token)throw new Error('No Hawk token');
  tokens.set(scope,auth.token);return auth.token;
 };
 const safe=async<T>(fn:()=>Promise<T>|T):Promise<T>=>{try{return await fn();}catch(e){throw Object.assign(new Error((e as Error).message),{safe:true});}};
 const callApi=async(ctx:ExtensionContext,input:any,signal:AbortSignal,update:(text:string)=>void=()=>{})=>{
  const plan0=await safe(()=>planRequest(input.operation,input.params??{},input.body));
  const plan=await safe(()=>loadSource(plan0,ctx.cwd,input.path));
  const op=plan.op,output=op.source?undefined:input.path;
  if((op.effect!=='read'||output)&&!permAllows(ctx,'hawk',op.effect==='destructive'?'destructive':'writes')){
   if(!ctx.hasUI)throw Object.assign(new Error('Interactive approval is required for Hawk API writes'),{safe:true});
   const title=op.effect==='destructive'?`⚠ Destructive Hawk API call: ${input.operation}?`:`Hawk API: ${input.operation}?`;
   notePermPrompt(ctx,'hawk');
   if(!await panelUi(ctx).confirm(title,`${describePlan(plan,output)}\n${PERMS_HINT}`,{signal}))return {status:'cancelled',action:'api',operation:input.operation};
  }
  signal.throwIfAborted();update(`calling ${input.operation}`);
  const scope=op.access==='read'?'read':'full';
  const auth=async()=>op.password?{password:await keychain(signal)}:op.access==='public'?{}:{token:await apiToken(scope,signal)};
  let response=await executeRequest(base,plan,{...await auth(),signal});
  if(response.httpStatus===401&&op.access!=='public'&&!op.password){tokens.delete(scope);response=await executeRequest(base,plan,{...await auth(),signal});}
  return safe(()=>finishResult(plan,response,{cwd:ctx.cwd,output}));
 };
 const api=(ctx:ExtensionContext,input:any,external?:AbortSignal,onUpdate?:(text:string)=>void)=>work(ctx,signal=>callApi(ctx,input,signal,text=>{ctx.ui.setStatus('hawk-report',`Hawk: ${text}`);onUpdate?.(text);}),external);
 const postReport=async(ctx:ExtensionContext,day:string,signal:AbortSignal,force=false)=>{
  const snapshot=day===dayKey(new Date()),key=day+(snapshot?'-snapshot':'');
  const release=await claim(stateDir,key);
  if(!release)return {status:'busy',action:'report',date:day};
  try{
   const state=await readState(stateDir,key);
   if(!force&&(state?.status==='published'||state?.status==='empty'))return {status:state.status==='published'?'already_published':'empty',action:'report',date:day,id:state.id};
   if(!pi.getCommands().some(c=>c.name==='report-generate'))throw new Error('Report extension unavailable');
   const {generateReport}=await import('../report/index.ts');
   const report=await generateReport(ctx,day,signal);
   if(report.status==='empty'){if(!snapshot)await saveState(stateDir,key,{status:'empty'});return {status:'empty',action:'report',date:day};}
   ctx.ui.setStatus('hawk-report',`Hawk: posting ${day}`);
   const token=await login(signal),result=await publish(base,token,day,report.content,signal,undefined,{manual:force});
   if(result.skipped)return {status:'trashed',action:'report',date:day,id:result.id};
   await saveState(stateDir,key,{status:'published',id:result.id,at:new Date().toISOString()});
   return {status:result.existing?'replaced':'published',action:'report',date:day,id:result.id,replacement:result.replacement};
  }finally{await release();}
 };
 const status=async()=>{const date=yesterday(),state=await readState(stateDir,date);return {status:running?'running':state?.status??'not_sent',date};};
 const work=(ctx:ExtensionContext,fn:(signal:AbortSignal)=>Promise<any>,external?:AbortSignal)=>{
  if(stopped||running)return Promise.resolve({status:'busy'});
  running=true;lastAttempt=Date.now();controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(9*60*1000),...(external?[external]:[])]);
  pending=fn(signal).finally(()=>{if(!stopped)ctx.ui.setStatus('hawk-report',undefined);running=false;pending=undefined;controller=undefined;});
  return pending;
 };
 const check=(ctx:ExtensionContext,input:any,external?:AbortSignal)=>work(ctx,async signal=>{
  const day=await diagnosticStage('date validation',async()=>{
   const day=resolveDate(input.date||input.text||'today');
   if(day>dayKey(new Date()))throw new Error('Cannot check a future report');
   return day;
  });
  ctx.ui.setStatus('hawk-report',`Hawk: checking ${day}`);
  const states=await diagnosticStage('local publication state',()=>Promise.all([readState(stateDir,day),readState(stateDir,day+'-snapshot')]));
  const token=await login(signal,true);
  return checkReport(base,token,day,signal,undefined,states.map(s=>s?.id).filter((id:any)=>typeof id==='string'));
 },external);
 const manual=(ctx:ExtensionContext,input:any,external?:AbortSignal,onUpdate?:(text:string)=>void)=>work(ctx,signal=>sendHawk({ctx:withPanelDialogs(ctx),input,signal,login,allowed:permAllows(ctx,'hawk','writes'),prompted:()=>notePermPrompt(ctx,'hawk'),hint:PERMS_HINT,report:(date:string,s:AbortSignal)=>postReport(ctx,date,s,true),update:(text:string)=>{ctx.ui.setStatus('hawk-report',`Hawk: ${text}`);onUpdate?.(text);}}),external);
 const announce=(ctx:ExtensionContext,result:any)=>ctx.ui.notify(`Hawk: ${result.status}${result.action?' · '+result.action:''}${result.date?' · '+result.date:''}`,['busy','trashed'].includes(result.status)?'warning':'info');
 const automatic=(ctx:ExtensionContext)=>{
  try{if(JSON.parse(readFileSync(join(stateDir,'settings.json'),'utf8')).automatic===false)return;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')return;}
  if(stopped||running||ctx.mode!=='tui'||Date.now()-lastAttempt<10*60*1000)return;
  void work(ctx,signal=>postReport(ctx,yesterday(),signal)).then(result=>{if(['published','trashed'].includes(result.status))announce(ctx,result);}).catch(()=>{if(!stopped)ctx.ui.notify('Automatic Hawk report failed; it can retry on later Pi use.','warning');});
 };
 // The hawk tool is always on: re-activate it if a tool selection (e.g. the
 // extensions manager's remembered /tools choices) left it out. Runs before each
 // agent turn, after earlier-loaded extensions have applied their selections.
 const keepActive=()=>{try{const active=pi.getActiveTools?.();if(active&&!active.includes('hawk'))pi.setActiveTools([...active,'hawk']);}catch{}};
 pi.on('session_start',(_event,ctx)=>{stopped=false;keepActive();automatic(ctx);});
 pi.on('before_agent_start',(_event,ctx)=>{keepActive();automatic(ctx);});
 pi.on('session_shutdown',async()=>{stopped=true;controller?.abort();try{await pending;}catch{}});
 pi.registerTool({
  name:'hawk',label:'Hawk',exposure:'model-only',
  description:'Post a private note, notepad note, journal entry, daily task(s), file upload, or Pi report to Hawk; check status; or call any Hawk API endpoint with action=api. A notepad note is undated and lists under Notepad; a journal entry is dated. action=check reads remote report metadata (default today) without generating or uploading anything. Uses the same approved flow as /hawk. Requires explicit UI confirmation before any manual upload unless the user allowed hawk in /perms; never bypass using shell scripts. Host paths resolve relative to the Pi working directory, outside Gondolin. Supply content or a path to a text file; note content is Markdown: prefer [text](url) links (bare URLs are wrapped as <url> automatically so they stay clickable); action=file uploads raw bytes. Ask the user if the destination or required content/path is unclear. action=api takes operation, params (path and query parameters) and body (JSON) and covers the whole Hawk API; read operations run without confirmation (using a read-only token where possible), while writes, destructive calls and saving a response to a host path (path) require UI approval (or a /perms hawk grant); files.upload reads path, admin.import may read JSON from path. Dates are YYYY-MM-DD. Operations: '+describeOperations(),
  promptSnippet:'Read, search and post Hawk notes, tasks, files and reports; call any Hawk API endpoint with approval',
  promptGuidelines:['Use the hawk tool for Hawk uploads and posting requests instead of terminal scripts, curl, or recreating authentication logic. Do not retry a failed manual write without checking with the user; a lost response may have saved successfully.'],
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},
  parameters:Type.Object({
   action:Type.Union(['note','journal','task','file','notepad','report','check','status','api'].map(v=>Type.Literal(v))),
   operation:Type.Optional(Type.Union(operationNames.map(v=>Type.Literal(v)),{description:'action=api: Hawk API operation'})),
   params:Type.Optional(Type.Record(Type.String(),Type.Union([Type.String(),Type.Number(),Type.Boolean()]),{description:'action=api: path and query parameters, e.g. {"type":"journal","limit":10} or {"nid":"…"}'})),
   body:Type.Optional(Type.Unknown({description:'action=api: JSON request body for operations marked +body'})),
   content:Type.Optional(Type.String({description:'Markdown/text, or tasks separated by newlines'})),
   path:Type.Optional(Type.String({description:'Host path: required for file uploads; optional text-file source for notes/tasks; for action=api the upload/import source, otherwise a new file to save the response to'})),
   title:Type.Optional(Type.String()),date:Type.Optional(Type.String({description:'today, yesterday, tomorrow or YYYY-MM-DD; ignored for note and notepad; reports cannot target future days'})),time:Type.Optional(Type.String({description:'Optional task time HH:MM'})),
  }),
  async execute(_id,params,signal,onUpdate,ctx){
   try{
    const result=params.action==='status'?await status():params.action==='check'?await check(ctx,params,signal):params.action==='api'?await api(ctx,params,signal,text=>onUpdate?.({content:[{type:'text',text}],details:{status:'running'}})):await manual(ctx,params,signal,text=>onUpdate?.({content:[{type:'text',text}],details:{status:'running'}}));
    return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
   }catch(error){
    if(params.action==='check'){
     const failure=reportCheckFailure(error);
     return {isError:true,content:[{type:'text',text:failure.message}],details:failure};
    }
    if(params.action==='api'){
     const message=(error as any)?.safe?(error as Error).message:'Hawk API call failed or was aborted (network, Keychain or login). No automatic retry was made; do not assume an interrupted write was unsaved.';
     return {isError:true,content:[{type:'text',text:message}],details:{status:'failed',action:'api',operation:params.operation}};
    }
    return {isError:true,content:[{type:'text',text:'Hawk operation failed or was aborted. No automatic retry was made. Check approval, input, Keychain and network; do not assume an interrupted upload was unsaved.'}],details:{status:'failed'}};
   }
  },
 });
 pi.registerCommand('hawk',{
  description:'Post notes, journal entries, tasks, files, notepad notes or reports; no args opens a guide',
  handler:async(args,ctx)=>{
   if(args.trim()==='help'){ctx.ui.notify(help,'info');return;}
   const runApi=async(input:any)=>{
    if(running){ctx.ui.notify('Hawk publisher is busy.','info');return;}
    try{const result=await api(ctx,input);if(result.status==='busy'||result.status==='cancelled')announce(ctx,result);else pi.sendMessage({customType:'hawk-api',content:formatApiResult(result),display:true});}
    catch(error){ctx.ui.notify((error as any)?.safe?(error as Error).message:'Hawk API call failed; check Keychain or network. Writes are not automatically retried.','warning');}
   };
   let tokens0:string[];try{tokens0=parseCommandArgs(args);}catch(e){ctx.ui.notify((e as Error).message,'warning');return;}
   if(tokens0[0]==='api'){
    if(!tokens0[1]||tokens0[1]==='help'){pi.sendMessage({customType:'hawk-api',content:'Hawk API operations:\n'+describeOperations().split('; ').join('\n'),display:true});return;}
    let input:any;try{input=parseApiArgs(tokens0.slice(1));}catch(e){ctx.ui.notify((e as Error).message,'warning');return;}
    await runApi(input);return;
   }
   let input:any;try{input=parseRoute(tokens0);}catch(e){ctx.ui.notify((e as Error).message,'warning');return;}
   const guided=!input.route;
   if(guided){const selected=await panelUi(ctx).select('What would you like to send to Hawk?',Object.keys(labels));if(!selected)return;input.route=labels[selected as keyof typeof labels];}
   if(input.route==='status'){announce(ctx,await status());return;}
   if(input.route==='api'){
    const operation=await panelUi(ctx).select('Hawk API operation',operationNames.map(n=>`${n} — ${operations[n].summary}`));if(!operation)return;
    const name=operation.split(' — ')[0],op=operations[name];
    const raw=await panelUi(ctx).input(`Parameters for ${name} (key=value …)`,'');if(raw===undefined)return;
    let parsed:any;try{parsed=parseApiArgs([name,...parseCommandArgs(raw)]);}catch(e){ctx.ui.notify((e as Error).message,'warning');return;}
    if(op.body){const text=await panelUi(ctx).editor('JSON body','{}');if(text===undefined)return;try{parsed.body=JSON.parse(text);}catch{ctx.ui.notify('Body must be valid JSON','warning');return;}}
    if(op.source==='bytes'){const path=await panelUi(ctx).input('Host file path to upload');if(!path)return;parsed.path=path;}
    await runApi(parsed);return;
   }
   if(input.route==='check'){
    if(guided){input.date=await panelUi(ctx).select('Check report for which day?',['today','yesterday']);if(!input.date)return;}
    try{const result=await check(ctx,input);if(result.status==='busy')announce(ctx,result);else pi.sendMessage({customType:'hawk-report-check',content:formatReportCheck(result),display:true});}
    catch(error){ctx.ui.notify(reportCheckFailure(error).message,'warning');}
    return;
   }
   if(running){ctx.ui.notify('Hawk publisher is busy.','info');return;}
   if(input.route==='report'){
    input.date=input.date||input.text||await panelUi(ctx).select('Report for which day?',['yesterday','today']);if(!input.date)return;
   }else if(input.route==='file'){
    input.path=input.file||input.text||await panelUi(ctx).input('Host file path to upload');if(!input.path)return;
   }else{
    if(guided&&!['note','notepad'].includes(input.route)){const date=await panelUi(ctx).input('Date (today, yesterday, tomorrow or YYYY-MM-DD)','today');if(date===undefined)return;input.date=date;}
    input.content=input.text||'';input.path=input.file;
    if(!input.content&&!input.path){input.content=await panelUi(ctx).editor(input.route==='task'?'Tasks (one per line)':'Note content (Markdown)','');if(!input.content)return;}
    if(input.route!=='task'&&!input.title){const title=await panelUi(ctx).input('Note title (optional)');if(title===undefined)return;input.title=title;}
   }
   void manual(ctx,{...input,action:input.route}).then(result=>announce(ctx,result)).catch(()=>ctx.ui.notify('Hawk operation failed; check input, Keychain or network. No manual upload is automatically retried.','warning'));
  },
 });
}
