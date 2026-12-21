import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '../../api/errors';
import { previewJSON } from './previewApi';
const base='/v1/agent/tasks/alerts';
type Preferences={enabled:boolean;timezone:string;quiet_start_minute:number|null;quiet_end_minute:number|null};
type AlertRow={id:string;task_id:string;title:string;available_at:string;read_at:string|null;result:{source_name?:string;entity_name?:string;title?:string}};
const clock=(m:number|null)=>m===null?'':String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const minutes=(v:string)=>{const [h,m]=v.split(':').map(Number);return h*60+m;};
export function AlertsPanel({ws,user,readOnly,onTask}:{ws:string;user:string;readOnly:boolean;onTask:(id:string)=>void}){
  const qc=useQueryClient();const key=['agent-alerts',ws,user];const [unread,setUnread]=useState(true);
  const [draft,setDraft]=useState<Preferences|null>(null);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const rows=useQuery({queryKey:[...key,'list',unread],queryFn:({signal})=>previewJSON<{items:AlertRow[]}>(ws,base+'?unread='+unread,'GET',undefined,signal),retry:false,refetchInterval:30000});
  const prefs=useQuery({queryKey:[...key,'prefs'],queryFn:({signal})=>previewJSON<Preferences>(ws,base+'/settings','GET',undefined,signal),retry:false});
  const p=draft??prefs.data;
  async function save(fn:()=>Promise<unknown>){if(busy)return;setBusy(true);setError('');try{await fn();await qc.invalidateQueries({queryKey:key});setDraft(null);}catch(e){setError(errorText(e));}finally{setBusy(false);}}
  return <section aria-label="In-app alerts"><h4>In-app alerts</h4>
    <p>Visible only to you. No email or push notifications are sent.</p>
    <label><input type="checkbox" checked={unread} onChange={e=>setUnread(e.target.checked)} /> Unread only</label>
    {rows.isPending&&<p>Loading alerts…</p>}{rows.isError&&<p role="alert">{errorText(rows.error)} <button onClick={()=>void rows.refetch()}>Retry alerts</button></p>}
    {rows.data?.items.length===0&&<p>{unread?'No unread alerts.':'No alerts to show.'}</p>}
    <ul>{rows.data?.items.map(x=><li key={x.id}><button onClick={()=>onTask(x.task_id)}>{x.title}</button> · {new Date(x.available_at).toLocaleString()}
      <p>{x.result.source_name||x.result.entity_name||x.result.title}</p>
      {!x.read_at&&!readOnly&&<button disabled={busy} onClick={()=>void save(()=>previewJSON(ws,base+'/'+x.id+'/read','POST'))}>Mark read</button>}</li>)}</ul>
    {prefs.isError&&<p role="alert">{errorText(prefs.error)}</p>}
    {p&&!readOnly&&<details><summary>Alert preferences</summary><form onSubmit={e=>{e.preventDefault();
      if((p.quiet_start_minute===null)!==(p.quiet_end_minute===null)||p.quiet_start_minute!==null&&p.quiet_start_minute===p.quiet_end_minute){setError('Set two different quiet-hour times, or clear both.');return;}
      void save(()=>previewJSON(ws,base+'/settings','PUT',p));}}>
      <label><input type="checkbox" checked={p.enabled} onChange={e=>setDraft({...p,enabled:e.target.checked})}/> Deliver in-app alerts</label>
      <label>Time zone <input required value={p.timezone} onChange={e=>setDraft({...p,timezone:e.target.value})}/></label>
      <label>Quiet hours start <input type="time" value={clock(p.quiet_start_minute)} onChange={e=>setDraft({...p,quiet_start_minute:e.target.value?minutes(e.target.value):null})}/></label>
      <label>Quiet hours end <input type="time" value={clock(p.quiet_end_minute)} onChange={e=>setDraft({...p,quiet_end_minute:e.target.value?minutes(e.target.value):null})}/></label>
      <button type="submit" disabled={busy||!draft}>Save alert preferences</button>
    </form></details>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
