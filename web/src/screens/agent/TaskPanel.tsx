import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '../../api/errors';
import { AlertsPanel } from './AlertsPanel';
import { useEntities, useRisks, useSources } from '../../api/queries';
import { previewJSON } from './previewApi';

type Task = {id:string; title:string; state:'active'|'paused'|'completed'|'cancelled'; cadence:string; timezone:string; next_run_at:string|null; kind:string};
type Run = {id:string; status:string; attempts:number; error_code:string|null; result: {kind:string; open_risk_records?:number; title?:string; score?:number; source_name?:string; stale?:boolean; state?:string;
  threshold?:number; above_threshold?:boolean; alert_triggered?:boolean; baseline?:boolean; top_risk_records?:{id:string;title:string;score:number}[]}|null};
const base = '/v1/agent/tasks';
const at = (value:string|null) => value ? new Date(value).toLocaleString() : 'No next run';
const localStart = () => { const d = new Date(Date.now() + 60000); return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,16); };
function RiskField({ws,value,change}:{ws:string;value:string;change:(v:string)=>void}) {
  const q = useRisks(ws, { limit:100 });
  return <label>Risk <select value={value} onChange={e => change(e.target.value)} required>
    <option value="">{q.isError ? 'Risks could not load' : 'Choose a workspace risk'}</option>
    {q.data?.pages.flatMap(p=>p.items).map(r=><option key={r.id} value={r.id}>{r.title}</option>)}
  </select></label>;
}

function EntityField({ws,kind,value,change}:{ws:string;kind:'supplier'|'route';value:string;change:(v:string)=>void}) {
  const q=useEntities(ws,'',true,kind);
  return <label>Workspace {kind} <select value={value} onChange={e=>change(e.target.value)} required>
    <option value="">{q.isError?'Could not load options':'Choose '+kind}</option>
    {q.data?.items.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}
  </select></label>;
}
function SourceField({ws,value,change}:{ws:string;value:string;change:(v:string)=>void}) {
  const q=useSources(ws);
  return <label>Workspace source <select value={value} onChange={e=>change(e.target.value)} required>
    <option value="">{q.isError?'Could not load sources':'Choose source'}</option>
    {q.data?.items.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}
  </select></label>;
}
export function TaskPanel({ws,user,readOnly}:{ws:string;user:string;readOnly:boolean}) {
  const qc = useQueryClient();
  const key = ['agent-tasks',ws,user];
  const [chosen, setChosen] = useState('');
  const [create, showCreate] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('risk_brief');
  const [cadence, setCadence] = useState('once');
  const [start, setStart] = useState(localStart);
  const [risk, setRisk] = useState('');
  const [entity,setEntity]=useState('');
  const [source,setSource]=useState('');
  const [hours,setHours]=useState(24);
  const [showAlerts,setShowAlerts]=useState(false);
  const [level, setLevel] = useState(60);
  const [ids] = useState(()=>new Map<string,string>());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const list = useQuery({queryKey:[...key,'list'],queryFn:({signal})=>previewJSON<{items:Task[]}>(ws,base,'GET',undefined,signal),retry:false});
  const detail = useQuery({queryKey:[...key,chosen],enabled:!!chosen,retry:false,
    queryFn:({signal})=>previewJSON<Task & {runs:Run[]}>(ws,base+'/'+chosen,'GET',undefined,signal),
    refetchInterval: q => q.state.data?.runs.some(r=>r.status==='queued'||r.status==='running') ? 3500 : false});
  const mutate = useMutation({mutationFn:async({path,method,body}:{path:string;method:string;body:Record<string,unknown>})=>{
    const tag=JSON.stringify([path,method,body]);
    if (method==='POST' && !path.endsWith('/retry') && !ids.has(tag)) ids.set(tag,crypto.randomUUID());
    const result=await previewJSON<{id:string}>(ws,path,method,ids.has(tag)?{...body,request_id:ids.get(tag)}:body);
    ids.delete(tag);
    return {result,path};
  },onSuccess:async({result,path})=>{ if(path===base){setChosen(result.id);showCreate(false);setTitle('');}
    await qc.invalidateQueries({queryKey:key}); }});
  const task=detail.data;
  const busy=mutate.isPending;
  const action=(verb:string) => mutate.mutate({path:base+'/'+chosen,method:'PATCH',body:{action:verb}});
  return <section className="ag-feature" aria-label="Scheduled tasks">
    <h3>Scheduled tasks</h3><p>Private to you in this workspace. Results appear here.</p>
    {list.isError && <p role="alert">{errorText(list.error)} <button onClick={()=>void list.refetch()}>Retry tasks</button></p>}
    {list.isPending ? <p>Loading tasks…</p> : list.isSuccess && !list.data.items.length && <p>No saved tasks yet.</p>}
    <ul>{list.data?.items.map(t=><li key={t.id}><button aria-pressed={t.id===chosen} onClick={()=>{setChosen(t.id);setConfirmCancel(false);}}>{t.title}</button> · {t.state}</li>)}</ul>
    {!readOnly && <button type="button" onClick={()=>showCreate(v=>!v)}>{create?'Close task form':'Create task'}</button>}
    {readOnly && <small>Your role can view tasks but cannot schedule or run them.</small>}
    {create && !readOnly && <form onSubmit={e=>{e.preventDefault(); if(busy)return;
      mutate.mutate({path:base,method:'POST',body:{title:title.trim(),kind,cadence,timezone:zone,first_run_at:new Date(start).toISOString(),
        ...(kind==='score_watch'?{risk_id:risk,threshold:level}:kind==='supplier_watch'||kind==='route_watch'?{entity_id:entity,threshold:level}:
        kind==='source_stale_watch'?{source_id:source,stale_after_hours:hours}:{})}});}}>
      <label>Task title <input required maxLength={120} value={title} onChange={e=>setTitle(e.target.value)} /></label>
      <label>Task type <select value={kind} onChange={e=>{setKind(e.target.value);setEntity('');}}><option value="risk_brief">Top open risks</option><option value="score_watch">Score threshold watch</option><option value="supplier_watch">Supplier watch</option>
        <option value="route_watch">Shipping route watch</option><option value="source_stale_watch">Stale source watch</option></select></label>
      {kind==='score_watch' && <RiskField ws={ws} value={risk} change={setRisk} />}
      {(kind==='supplier_watch'||kind==='route_watch')&&<EntityField ws={ws} value={entity} change={setEntity} kind={kind==='supplier_watch'?'supplier':'route'} />}
      {kind==='source_stale_watch'&&<><SourceField ws={ws} value={source} change={setSource}/><label>Hours without sync <input type="number" min={1} max={720} required value={hours} onChange={e=>setHours(Number(e.target.value))}/></label></>}
      {['score_watch','supplier_watch','route_watch'].includes(kind) && <><label>Score threshold <input type="number" min={0} max={100} value={level} onChange={e=>setLevel(Number(e.target.value))} required /></label></>}
      <label>Repeat <select value={cadence} onChange={e=>setCadence(e.target.value)}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>
      <label>First run ({zone}) <input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)} required /></label>
      <button disabled={busy||!title.trim()} type="submit">Save schedule</button>
    </form>}
    {mutate.isError && <p role="alert">{errorText(mutate.error)}</p>}
    {chosen && detail.isError && <p role="alert">{errorText(detail.error)} <button onClick={()=>void detail.refetch()}>Retry task details</button></p>}
    {task && <div><h4>{task.title}</h4><p>{task.cadence} · {at(task.next_run_at)} · {task.state}</p>
      {!readOnly && <div className="ag-feature-actions">
        {task.state==='active' && <><button disabled={busy} onClick={()=>mutate.mutate({path:base+'/'+chosen+'/runs',method:'POST',body:{}})}>Run now</button>
          <button disabled={busy} onClick={()=>action('pause')}>Pause schedule</button></>}
        {task.state==='paused' && <button disabled={busy} onClick={()=>action('resume')}>Resume schedule</button>}
        {['active','paused'].includes(task.state) && (confirmCancel ?
          <><button disabled={busy} onClick={()=>{setConfirmCancel(false);action('cancel');}}>Confirm cancellation</button>
            <button disabled={busy} onClick={()=>setConfirmCancel(false)}>Keep task</button></>
          : <button disabled={busy} onClick={()=>setConfirmCancel(true)}>Cancel schedule</button>)}
      </div>}
      <h4>Recent runs</h4>{!task.runs.length && <p>No runs recorded yet.</p>}
      {task.runs.map(r=><div key={r.id}><b>{r.status}</b>{r.error_code && <span> · {r.error_code}</span>}
        {r.status==='completed'&&r.result && <p>{r.result.kind==='risk_brief'?`${r.result.open_risk_records} open risk records`:
          r.result.kind==='source_stale_watch'?[(r.result.source_name||'Source'),r.result.state?.replaceAll('_',' ')].filter(Boolean).join(': '):
          r.result.score==null?'No open scored risk for this target.':`${r.result.title}: score ${r.result.score}, threshold ${r.result.threshold}`}</p>}
        {r.status==='completed'&&r.result&&r.result.kind!=='risk_brief'&&<p>{r.result.kind==='source_stale_watch'?(r.result.alert_triggered?'Source freshness alert recorded.':'No new freshness alert.'):
          r.result.baseline?'Baseline recorded.':r.result.alert_triggered?'Score crossed the threshold.':'No new crossing.'}</p>}
        {r.status==='completed'&&r.result?.top_risk_records && <ul>{r.result.top_risk_records.map(x=><li key={x.id}>{x.title}: {x.score}</li>)}</ul>}
        {!readOnly&&r.status==='failed'&&r.attempts<3&&task.state==='active'&&<button disabled={busy} onClick={()=>mutate.mutate({path:base+'/'+chosen+'/runs/'+r.id+'/retry',method:'POST',body:{}})}>Retry failed run</button>}
      </div>)}
    </div>}
    <button type="button" aria-expanded={showAlerts} onClick={()=>setShowAlerts(v=>!v)}>{showAlerts?'Hide in-app alerts':'View in-app alerts'}</button>
    {showAlerts&&<AlertsPanel ws={ws} user={user} readOnly={readOnly} onTask={setChosen}/>}
  </section>;
}
