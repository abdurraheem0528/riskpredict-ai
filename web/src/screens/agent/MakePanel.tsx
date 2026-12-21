import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '../../api/errors';
import { previewJSON, previewRequest } from './previewApi';

const kinds = {executive_brief:'Executive brief',supplier_report:'Supplier report',compliance_report:'Compliance report',
  board_slides:'Board slides',risk_register:'Risk register',scenario_comparison:'Scenario comparison',
  supplier_comparison:'Supplier comparison',financial_exposure:'Financial exposure',mitigation_plan:'Mitigation plan',
  continuity_plan:'Continuity plan',incident_playbook:'Incident playbook',supplier_draft:'Supplier message draft',
  risk_heatmap:'Risk heatmap',dashboard:'Dashboard snapshot'};
const mime:Record<string,string>={txt:'text/plain',csv:'text/csv',pdf:'application/pdf',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png'};
type FileMeta={id:string;filename:string;size_bytes:number;expires_at:string};
type Evidence={status:string;citations:{locator:string;text:string}[];notes:string[];truncated:boolean};
type FileInfo=FileMeta & {evidence:Evidence};
type FileAnswer={file_id:string;status:string;notice:string;citations:{locator:string;text:string}[];truncated:boolean;
  supplier_match?:string;supplier_record?:{name:string;countries:string[];annual_spend:string|null;spend_currency:string|null}|null};
type Artifact={id:string;version:number;versions?:{version:number}[];formats:string[];snapshot:{title:string;kind:string;note:string;scope:string;as_of:string;assumption:string;
  items:{title:string;summary:string;source:string}[];citations:{source:string;text:string}[]}};
const base='/v1/agent';

export function MakePanel({ws,user,chat,attachOpen}:{ws:string;user:string;chat:string|null;attachOpen:boolean}) {
  const qc=useQueryClient();
  const key=['agent-documents',ws,user];
  const [fileId,setFileId]=useState('');
  const [question,setQuestion]=useState('');
  const [supplier,setSupplier]=useState('');
  const [answer,setAnswer]=useState<FileAnswer|null>(null);
  const [id,setId]=useState('');
  const [kind,setKind]=useState('executive_brief');
  const [title,setTitle]=useState('');
  const [note,setNote]=useState('');
  const [edit,setEdit]=useState(false);
  const [busy,setBusy]=useState('');
  const [failure,setFailure]=useState('');
  const fileList=useQuery({queryKey:[...key,'files'],queryFn:({signal})=>previewJSON<{files:FileMeta[]}>(ws,base+'/files','GET',undefined,signal),retry:false});
  const file=useQuery({queryKey:[...key,'file',fileId],enabled:!!fileId,queryFn:({signal})=>previewJSON<FileInfo>(ws,base+'/files/'+fileId,'GET',undefined,signal),retry:false});
  const list=useQuery({queryKey:[...key,'artifacts'],queryFn:({signal})=>previewJSON<{artifacts:{id:string;title:string;version:number}[]}>(ws,base+'/artifacts','GET',undefined,signal),retry:false});
  const artifact=useQuery({queryKey:[...key,'artifact',id],enabled:!!id,queryFn:({signal})=>previewJSON<Artifact>(ws,base+'/artifacts/'+id,'GET',undefined,signal),retry:false});
  const a=artifact.data;
  async function act(label:string, fn:()=>Promise<void>) {
    if(busy)return; setBusy(label);setFailure('');
    try{await fn();}catch(e){setFailure(errorText(e));}finally{setBusy('');}
  }
  async function upload(f:File) {
    const ext=f.name.split('.').pop()?.toLowerCase()||'';
    if(!mime[ext] || f.size>4*1024*1024 || !f.size){setFailure('Choose a supported file between 1 byte and 4 MiB.');return;}
    await act('Uploading file',async()=>{
      const qs=new URLSearchParams({filename:f.name,...(chat?{chat_id:chat}:{})});
      const r=await previewRequest(ws,base+'/files?'+qs,{method:'POST',headers:{'Content-Type':mime[ext]},body:f});
      const saved=await r.json() as FileInfo;
      qc.setQueryData([...key,'file',saved.id],saved);setFileId(saved.id);
      await fileList.refetch();
    });
  }
  async function make(){
    await act('Saving document',async()=>{
      const result=edit&&a ? await previewJSON<Artifact>(ws,base+'/artifacts/'+a.id+'/versions','POST',{base_version:a.version,title,note})
        : await previewJSON<Artifact>(ws,base+'/artifacts','POST',{kind,...(title.trim()?{title:title.trim()}:{}),note,...(fileId?{file_id:fileId}:{})});
      setId(result.id);qc.setQueryData([...key,'artifact',result.id],result);setEdit(false);setTitle('');setNote('');
      await list.refetch();await qc.invalidateQueries({queryKey:[...key,'artifact',result.id]});
    });
  }
  async function download(version:number,format:string){
    if(!a)return;
    await act('Preparing download',async()=>{
      const res=await previewRequest(ws,base+'/artifacts/'+a.id+'/versions/'+version+'/download?format='+encodeURIComponent(format));
      const blob=await res.blob();const url=URL.createObjectURL(blob);const link=document.createElement('a');
      link.href=url;link.download=(a.snapshot.title.replace(/[^a-zA-Z0-9 _-]/g,'').slice(0,70)||'RiskPredict')+'-v'+version+'.'+format;
      document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
  }
  return <section className="ag-feature" aria-label="Make workspace documents">
    <h3>{attachOpen?'Workspace attachments':'Make a document'}</h3>
    <p>Private to you in this workspace. Only the selected attachment is included in the document.</p>
    <label>Attach a file <input type="file" accept={Object.keys(mime).map(e=>'.'+e).join(',')} disabled={!!busy}
      onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void upload(f);}} /></label>
    <small>PDF, Word, Excel, CSV, text or image · up to 4 MiB.</small>
    {fileList.isError && <p role="alert">{errorText(fileList.error)} <button onClick={()=>void fileList.refetch()}>Retry file list</button></p>}
    <label>Attachment for this document <select value={fileId} onChange={e=>setFileId(e.target.value)} disabled={edit}>
      <option value="">No attachment</option>{fileList.data?.files.map(f=><option key={f.id} value={f.id}>{f.filename}</option>)}</select></label>
    {file.isError && <p role="alert">{errorText(file.error)}</p>}
    {file.data && <details><summary>{file.data.filename}: {file.data.evidence.status.replaceAll('_',' ')}</summary>
      {file.data.evidence.citations.map((c,i)=><p key={i}>{c.locator}: {c.text}</p>)}
      {file.data.evidence.notes.map((n,i)=><p key={i}>{n}</p>)}
      {file.data.evidence.truncated && <p>Only part of this file was extracted.</p>}
    </details>}
    {file.data && <details><summary>Ask about this file</summary>
      <form onSubmit={e=>{e.preventDefault();setAnswer(null);void act('Finding cited passages',async()=>{
        const result=await previewJSON<FileAnswer>(ws,base+'/files/'+fileId+'/analyze','POST',
          {question:question.trim(),...(supplier.trim()?{supplier_name:supplier.trim()}:{})});setAnswer(result);
      });}}>
        <label>Question about the attachment <input required minLength={3} maxLength={500} value={question} onChange={e=>setQuestion(e.target.value)} /></label>
        <label>Exact workspace supplier (optional) <input maxLength={160} value={supplier} onChange={e=>setSupplier(e.target.value)} /></label>
        <button type="submit" disabled={!!busy || question.trim().length<3}>Find cited passages</button>
      </form>
      {answer?.file_id===fileId&&<div role="status"><p>{answer.notice}</p>
        {answer.citations.map((c,i)=><p key={i}>{c.locator}: {c.text}</p>)}
        {answer.supplier_match&&<p>Supplier match: {answer.supplier_match.replaceAll('_',' ')}{answer.supplier_record?' · '+answer.supplier_record.name:''}</p>}
        {answer.truncated&&<p>Only part of the document was searched.</p>}
      </div>}
    </details>}
    <form onSubmit={e=>{e.preventDefault();void make();}}>
      {!edit && <label>Document type <select value={kind} onChange={e=>setKind(e.target.value)}>
        {Object.entries(kinds).map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>}
      <label>Title {edit?'':'(optional)'} <input value={title} required={edit} maxLength={120} onChange={e=>setTitle(e.target.value)} /></label>
      <label>Note (optional) <textarea value={note} maxLength={1000} onChange={e=>setNote(e.target.value)} /></label>
      <div className="ag-feature-actions"><button disabled={!!busy} type="submit">{edit?'Save new version':'Create document'}</button>
        {edit&&<button type="button" onClick={()=>{setEdit(false);setTitle('');setNote('');}}>Cancel edit</button>}</div>
    </form>
    {busy&&<p role="status">{busy}…</p>}{failure&&<p role="alert">{failure}</p>}
    {list.isError && <p role="alert">{errorText(list.error)} <button onClick={()=>void list.refetch()}>Retry documents</button></p>}
    {list.data&&list.data.artifacts.length>0&&<label>Saved documents <select value={id} onChange={e=>{setId(e.target.value);setEdit(false);setTitle('');setNote('');}}>
      <option value="">Choose a document</option>{list.data.artifacts.map(d=><option key={d.id} value={d.id}>{d.title} · v{d.version}</option>)}</select></label>}
    {artifact.isError&&<p role="alert">{errorText(artifact.error)}</p>}
    {a&&<article aria-label="Document preview"><h4>{a.snapshot.title}</h4><p>Version {a.version} · {a.snapshot.scope}</p>
      {a.snapshot.note&&<p>{a.snapshot.note}</p>}
      {a.snapshot.items.length===0&&<p>No matching workspace records.</p>}
      {a.snapshot.items.map((it,i)=><details key={i}><summary>{it.title}</summary><p>{it.summary}</p><p>{it.source}</p></details>)}
      {a.snapshot.citations.map((c,i)=><p key={i}>{c.source}: {c.text}</p>)}<p>{a.snapshot.assumption}</p>
      <button disabled={!!busy} onClick={()=>{setTitle(a.snapshot.title);setNote(a.snapshot.note);setEdit(true);}}>Edit title or note</button>
      <div className="ag-feature-actions">{a.formats.map(f=><button key={f} disabled={!!busy} onClick={()=>void download(a.version,f)}>Download {f.toUpperCase()}</button>)}</div>
      {!!a.versions?.some(v=>v.version<a.version)&&<details><summary>Earlier versions</summary>
        {a.versions.filter(v=>v.version<a.version).map(v=><button key={v.version} disabled={!!busy} onClick={()=>void download(v.version,'pdf')}>Download v{v.version} PDF</button>)}</details>}
    </article>}
  </section>;
}
