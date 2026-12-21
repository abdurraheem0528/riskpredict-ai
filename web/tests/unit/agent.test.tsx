import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { server } from '../setup';
import { handlers } from '../fixtures/handlers';
import { API, WS } from '../fixtures/data';
import { answer, chats } from '../fixtures/assistant';

function boot(path = '/agent') {
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', path);
  render(<App client={makeQueryClient()} />);
  return userEvent.setup();
}

const button = (name: string) => screen.getByRole('button', { name });
const composer = () => screen.findByRole('textbox', { name: 'Message RiskPredict' });
const conversation = () => within(screen.getByRole('log', { name: 'Agent conversation' }));

describe('RiskPredict Agent', () => {
  it('opens a dedicated conversation from the dashboard and switches back to Executive', async () => {
    const user = boot('/dashboard');
    const views = await screen.findByRole('group', { name: 'View' });
    expect(within(views).getAllByRole('button').map(b => b.textContent)).toEqual(['Risk manager', 'Executive', 'Agent']);
    await user.click(button('Agent'));
    expect(await composer()).toHaveFocus();
    expect(window.location.pathname).toBe('/agent');
    expect(screen.queryByRole('group', { name: 'View' })).not.toBeInTheDocument();
    expect(conversation().getByText(/your personal RiskPredict assistant/)).toBeVisible();
    await user.click(button('Switch view'));
    await user.click(button('Executive'));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeVisible();
    expect(button('Executive')).toHaveAttribute('aria-pressed', 'true');
    await user.click(button('Agent'));
    expect(await composer()).toBeVisible();
  });

  it('does not offer the manager view to an executive-only account', async () => {
    server.use(...handlers('active', { role: 'viewer', portalRole: 'executive' }));
    const user = boot('/executive');
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await composer();
    await user.click(button('Switch view'));
    expect(screen.queryByRole('button', { name: 'Risk manager' })).not.toBeInTheDocument();
    expect(button('Executive')).toBeVisible();
  });

  it('prepares a question without sending, then sends on Enter and keeps the reply in the thread', async () => {
    const user = boot();
    const input = await composer();
    await user.click(button('Suggested questions'));
    const question = 'Which suppliers are most exposed?';
    await user.click(button(question));
    expect(input).toHaveValue(question);
    expect(conversation().queryByText(question)).not.toBeInTheDocument();
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(input).toHaveValue(question + '\n');
    await user.keyboard('{Enter}');
    expect(await conversation().findByText(answer(question).text)).toBeVisible();
    expect(conversation().getByText(answer(question).text).closest('.ag-bubble')).toHaveClass('ag-enter');
    expect(conversation().getByText(question)).toBeVisible();
    expect(window.location.search).toMatch(/^\?chat=/);
    expect(input).toHaveValue('');
    await user.type(input, 'Which data sources?{Enter}');
    expect(await conversation().findByText(answer('sources').text)).toBeVisible();
    expect(conversation().getByText(answer('sources').text).closest('.ag-bubble')).toHaveClass('ag-enter');
    expect(conversation().getByText(question)).toBeVisible();
  });

  it('keeps drafts separate while searching and switching sessions', async () => {
    const user = boot();
    const input = await composer();
    await user.type(input, 'Draft for a new chat');
    await user.click(button('Search sessions'));
    await user.type(screen.getByRole('searchbox'), 'why');
    await user.click(await screen.findByRole('button', { name: chats[0].title }));
    expect(await conversation().findByText(answer('why').text)).toBeVisible();
    expect(conversation().getByText(answer('why').text).closest('.ag-bubble')).not.toHaveClass('ag-enter');
    expect(input).toHaveValue('');
    await user.type(input, 'Follow up');
    await user.click(button('New session'));
    expect(input).toHaveValue('Draft for a new chat');
    await user.click(button(chats[0].title));
    expect(input).toHaveValue('Follow up');
  });

  it('restores a failed message and lets the user retry', async () => {
    server.use(http.post(API + '/v1/assistant/messages', () =>
      HttpResponse.json({ code: 'ai_unavailable', detail: 'Please retry.' }, { status: 503 }), { once: true }));
    const user = boot();
    const input = await composer();
    await user.type(input, 'What if we close a port?{Enter}');
    expect(await conversation().findByRole('alert')).toHaveTextContent('Please retry.');
    expect(input).toHaveValue('What if we close a port?');
    await user.click(button('Try again'));
    expect(await conversation().findByText(answer('what if').text)).toBeVisible();
    expect(conversation().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the draft when the user stops waiting for a response', async () => {
    server.use(http.post(API + '/v1/assistant/messages', async () => {
      await delay(300);
      return HttpResponse.error();
    }, { once: true }));
    const user = boot();
    const input = await composer();
    await user.type(input, 'Which supplier?{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Stop waiting' }));
    expect(input).toHaveValue('Which supplier?');
    expect(button('Send')).toBeEnabled();
    expect(conversation().queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Agent workspace research', () => {
  it('sends the actual research mode request, renders evidence and leaves a saved thread', async () => {
    const requests: unknown[] = [];
    const chat = chats[0];
    server.use(http.post(API + '/v1/assistant/investigations/messages', async ({ request }) => {
      requests.push({ws: request.headers.get('X-Workspace-Id'), body: await request.json()});
      return HttpResponse.json({chat_id: chat.id, user_message: {...chat.messages[0], text: 'Investigate suppliers'},
        assistant_message: {...chat.messages[1], text: 'One stored match.', cards: [{
          kind: 'investigation', report: {status:'partial', specialists:[{specialty:'financial',status:'unavailable'}],
            findings:[{ref:'E1',risk_id:'123',entity:'Demo Supplier',risk:'Route risk',headline:'Stored report',
              source:'Example Journal',published_at:'2026-01-03T00:00:00Z',url:'https://example.org/report'}],
            limitations:['No live web search was run.']},
        }]}}, {status:201});
    }));
    const user = boot();
    const input = await composer();
    await user.click(button('Suggested questions'));
    await user.click(button('Investigate workspace evidence'));
    expect(input).toHaveAttribute('placeholder','Ask about your workspace evidence');
    await user.type(input, 'Investigate suppliers{Enter}');
    const card = await screen.findByRole('article',{ name:'Workspace investigation' },{timeout:3500});
    expect(within(card).getByText('Some specialists could not finish.')).toBeVisible();
    expect(within(card).getByRole('link',{name:/Stored report/})).toHaveAttribute('href','https://example.org/report');
    expect(requests).toEqual([{ws:WS,body:{question:'Investigate suppliers'}}]);
    expect(window.location.search).toContain(chat.id);
    await user.click(within(card).getByText('What was checked'));
    expect(within(card).getByText('No live web search was run.')).toBeVisible();
  });
});

describe('Agent schedule actions', () => {
  it('creates and controls tasks without treating an accepted run as completed', async () => {
    const base=API+'/v1/agent/tasks';
    const id='570069b2-b314-473f-86d3-b703c45edfc0';
    const task={id,title:'Morning risk brief',state:'active',kind:'risk_brief',cadence:'daily',next_run_at:null};
    let saved=false, queued=false;
    const calls:string[]=[];
    server.use(
      http.get(base,()=>HttpResponse.json({items:saved?[task]:[]})),
      http.post(base,async({request})=>{const b=await request.json() as Record<string,string>;
        if(!b.request_id||b.cadence!=='daily'||request.headers.get('X-Workspace-Id')!==WS) return new HttpResponse(null,{status:422});
        saved=true;calls.push('save');return HttpResponse.json(task,{status:201});}),
      http.get(base+'/'+id,()=>HttpResponse.json({...task,runs:queued?[{id:'r1',status:'queued',result:null}]:[]})),
      http.post(base+'/'+id+'/runs',()=>{queued=true;calls.push('run');return HttpResponse.json({id:'r1',status:'queued'},{status:202});}),
      http.patch(base+'/'+id,()=>{task.state='paused';calls.push('pause');return HttpResponse.json(task);}),
    );
    const user=boot();
    await composer();
    await user.click(button('Tasks'));
    const panel=within(await screen.findByRole('region',{name:'Scheduled tasks'}));
    await user.click(panel.getByRole('button',{name:'Create task'}));
    await user.type(panel.getByLabelText('Task title'),'Morning risk brief');
    await user.selectOptions(panel.getByLabelText('Repeat'),'daily');
    await user.click(panel.getByRole('button',{name:'Save schedule'}));
    await user.click(await panel.findByRole('button',{name:'Run now'}));
    expect(await panel.findByText('queued')).toBeVisible();
    expect(panel.queryByText('completed')).not.toBeInTheDocument();
    await user.click(panel.getByRole('button',{name:'Pause schedule'}));
    expect(await panel.findByRole('button',{name:'Resume schedule'})).toBeVisible();
    expect(calls).toEqual(['save','run','pause']);
  });
});

describe('Agent Make workflow', () => {
  it('uploads a source, displays a real passage, makes a document and saves a new version', async () => {
    const base=API+'/v1/agent';
    const file={id:'file-id',filename:'evidence.txt',evidence:{status:'extracted',citations:[{locator:'line 1',text:'Invoice payment is overdue.'}],notes:[],truncated:false}};
    const snap={kind:'executive_brief',title:'Demo report',note:'',scope:'Open workspace risks',as_of:'2026-01-01',assumption:'Not a confirmed loss.',items:[],citations:[]};
    const a={id:'doc-id',version:1,formats:['pdf','docx'],snapshot:snap};
    let uploaded=false,made=false,questioned=false,revised=false;
    server.use(
      http.get(base+'/files',()=>HttpResponse.json({files:uploaded?[file]:[]})),
      http.post(base+'/files',({request})=>{uploaded=request.headers.get('Content-Type')==='text/plain'&&new URL(request.url).searchParams.get('filename')==='evidence.txt';
        return HttpResponse.json(file,{status:201});}),
      http.get(base+'/files/file-id',()=>HttpResponse.json(file)),
      http.post(base+'/files/file-id/analyze',async({request})=>{const b=await request.json() as {question:string};questioned=b.question==='invoice';
        return HttpResponse.json({file_id:file.id,citations:file.evidence.citations,notice:'Matching excerpts only.',truncated:false});}),
      http.get(base+'/artifacts',()=>HttpResponse.json({artifacts:made?[{id:a.id,title:snap.title,version:a.version}]:[]})),
      http.post(base+'/artifacts',async({request})=>{const b=await request.json() as {file_id:string};made=b.file_id===file.id;return HttpResponse.json(a,{status:201});}),
      http.get(base+'/artifacts/doc-id',()=>HttpResponse.json({...a,versions:[{version:a.version}]})),
      http.post(base+'/artifacts/doc-id/versions',async({request})=>{const b=await request.json() as {base_version:number;title:string};
        revised=b.base_version===1;a.version=2;snap.title=b.title;return HttpResponse.json(a,{status:201});}),
    );
    const user=boot();await composer();
    await user.click(button('Suggested questions'));await user.click(button('Attach a file'));
    const panel=within(await screen.findByRole('region',{name:'Make workspace documents'}));
    await user.upload(panel.getByLabelText('Attach a file'),new File(['Invoice payment is overdue.'],'evidence.txt',{type:'text/plain'}));
    await user.click(await panel.findByText('Ask about this file'));
    await user.type(panel.getByLabelText('Question about the attachment'),'invoice');
    await user.click(panel.getByRole('button',{name:'Find cited passages'}));
    expect(await panel.findByText('Matching excerpts only.')).toBeVisible();
    await user.click(panel.getByRole('button',{name:'Create document'}));
    const preview=within(await panel.findByRole('article',{name:'Document preview'}));
    expect(preview.getByRole('button',{name:'Download PDF'})).toBeVisible();
    await user.click(preview.getByRole('button',{name:'Edit title or note'}));
    const input=panel.getByLabelText('Title',{exact:true});await user.clear(input);await user.type(input,'Revised report');
    await user.click(panel.getByRole('button',{name:'Save new version'}));
    expect(await preview.findByRole('heading',{name:'Revised report'})).toBeVisible();
    expect([uploaded,questioned,made,revised]).toEqual([true,true,true,true]);
  });
});

describe('Private monitoring inbox', () => {
  it('marks a real listed alert read and saves a local quiet-hours window', async () => {
    const base=API+'/v1/agent/tasks';
    const alert={id:'alert01',title:'Supplier score crossed',task_id:'task01',available_at:'2026-01-02T03:04:00Z',read_at:null,result:{entity_name:'Demo supplier'}};
    let read=false,quiet=false;
    server.use(http.get(base,()=>HttpResponse.json({items:[]})),
      http.get(base+'/alerts',()=>HttpResponse.json({items:read?[]:[alert]})),
      http.post(base+'/alerts/alert01/read',()=>{read=true;return HttpResponse.json({...alert,read_at:'2026-01-02T03:10:00Z'});}),
      http.get(base+'/alerts/settings',()=>HttpResponse.json({enabled:true,timezone:'UTC',quiet_start_minute:null,quiet_end_minute:null})),
      http.put(base+'/alerts/settings',async({request})=>{const body=await request.json() as {quiet_start_minute:number;quiet_end_minute:number};
        quiet=body.quiet_start_minute===1320&&body.quiet_end_minute===360;return HttpResponse.json(body);}));
    const user=boot();await composer();await user.click(button('Tasks'));
    await user.click(await screen.findByRole('button',{name:'View in-app alerts'}));
    await user.click(await screen.findByRole('button',{name:'Mark read'}));
    expect(await screen.findByText('No unread alerts.')).toBeVisible();
    await user.click(screen.getByText('Alert preferences'));
    await user.type(screen.getByLabelText('Quiet hours start'),'22:00');await user.type(screen.getByLabelText('Quiet hours end'),'06:00');
    await user.click(button('Save alert preferences')); expect(read&&quiet).toBe(true);
  });
});

describe('Agent channels and draft reviews', () => {
  it('loads real channel posts, keeps chat separate, and approves text without an external action', async () => {
    const base = API + '/v1/agent';
    const { user: person } = await import('../fixtures/data');
    const ch = {id:'channel-a',name:'risk-ops',created_by:person.id,visibility:'workspace',unread:1};
    const review = {id:'r1',channel_id:ch.id,reviewer_id:person.id,title:'Review the board note',draft_text:'Do not send this draft.',status:'pending',reason:null,executes_action:false};
    const posts = [{id:'p1',author_id:person.id,body:'Check inventory on Thursday.',pinned:false,parent_id:null,mentions:[],created_at:'2026-12-22T00:00:00Z'}];
    const external: string[] = [];
    let decision: unknown;
    server.use(
      http.get(base+'/channels', () => HttpResponse.json({items:[ch]})),
      http.get(base+'/channels/channel-a/posts', () => HttpResponse.json({items:posts})),
      http.get(base+'/reviews', () => HttpResponse.json({items:[review]})),
      http.get(API+'/v1/workspaces/'+WS+'/members', () => HttpResponse.json({items:[]})),
      http.post(API+'/v1/assistant/messages', () => { external.push('chat'); return HttpResponse.error(); }),
      http.post(base+'/reviews/r1/decision', async ({request}) => {
        decision = await request.json();
        review.status = 'approved';
        return HttpResponse.json({ decision:'approved', executes_action:false }, { status:201 });
      }),
    );
    const user = boot(); await composer();
    await user.click(button('Channels'));
    const panel = within(await screen.findByRole('region',{name:'Workspace channels'}));
    expect(await panel.findByText('Check inventory on Thursday.')).toBeVisible();
    expect(screen.queryByRole('textbox',{name:'Message RiskPredict'})).not.toBeInTheDocument();
    await user.click(await panel.findByText('Review the board note · pending'));
    await user.click(panel.getByRole('button',{name:'Approve draft text'}));
    expect(await panel.findByText('Draft decision saved. Nothing was executed.')).toBeVisible();
    expect(await panel.findByText('Review the board note · approved')).toBeVisible();
    expect(decision).toEqual({decision:'approved',reason:''});
    expect(external).toEqual([]);
  });
});

describe('Private saved sessions and opt-in personal memory', () => {
  it('saves exactly the selected text only after confirmation, never cards or other messages', async () => {
    const path = API + '/v1/agent/sessions';
    const chat = chats[0];
    const stored = {id:'snapshot-1',title:'First message',folder:'',pinned:false,turn_count:1};
    let request: unknown;
    server.use(http.get(path,()=>HttpResponse.json({items:request?[stored]:[]})),
      http.get(path+'/'+stored.id,()=>HttpResponse.json({...stored,messages:chat.messages.slice(0,1)})),
      http.post(path,async({request:req})=>{request=await req.json();return HttpResponse.json(stored,{status:201});}));
    const user=boot('/agent?chat='+chat.id); await composer();
    await screen.findByLabelText('You',{selector:'.ag-bubble'});
    await user.click(button('Saved sessions'));
    const panel=within(await screen.findByRole('region',{name:'Private saved sessions'}));
    await user.click(panel.getByText('Save selected chat messages'));
    expect(request).toBeUndefined();
    await user.type(panel.getByLabelText('Snapshot title'),'First message');
    const turns=within(panel.getByRole('group',{name:'Choose exactly which message text to save'}));
    await user.click(turns.getAllByRole('checkbox')[0]);
    await user.click(panel.getByRole('button',{name:'Save private copy'}));
    expect(request).toBeUndefined();
    await user.click(panel.getByLabelText('Save only the selected text. Do not copy attachments or evidence cards.'));
    await user.click(panel.getByRole('button',{name:'Save private copy'}));
    expect(await panel.findByText('Private copy saved.')).toBeVisible();
    expect(request).toEqual({title:'First message',folder:'',consent:true,request_id:expect.any(String),
      messages:[{role:chat.messages[0].role,text:chat.messages[0].text}]});
  });

  it('does not query recall until the user opts in and exposes the manual shutdown', async () => {
    const path = API + '/v1/agent/memory';
    const requests:string[]=[];
    let enabled=false;
    server.use(http.get(path,()=>HttpResponse.json({items:[]})),
      http.get(path+'/settings',()=>HttpResponse.json({recall_enabled:enabled})),
      http.get(path+'/recall',()=>{requests.push('recall');return HttpResponse.json({items:[]});}),
      http.put(path+'/settings',async({request})=>{const b=await request.json() as {recall_enabled:boolean};enabled=b.recall_enabled;
        requests.push(String(enabled));return HttpResponse.json(b);}));
    const user=boot(); await composer();
    await user.click(button('Account')); await user.click(button('Personal memory'));
    const panel=within(await screen.findByRole('region',{name:'Personal memory'}));
    expect(await panel.findByText('Recall is off.')).toBeVisible();
    await user.click(panel.getByRole('button',{name:'Turn on recall'}));
    expect(requests).toEqual([]);
    await user.click(panel.getByLabelText('Let RiskPredict show recent personal notes here.'));
    await user.click(panel.getByRole('button',{name:'Turn on recall'}));
    expect(await panel.findByText('Recall is on.')).toBeVisible();
    await user.click(panel.getByText('Recently recalled notes'));
    expect(await panel.findByText('No notes yet.')).toBeVisible();
    await user.click(panel.getByRole('button',{name:'Turn off recall'}));
    expect(await panel.findByText('Recall is off.')).toBeVisible();
    expect(requests).toEqual(['true','recall','false']);
  });
});
