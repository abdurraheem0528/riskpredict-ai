import { http, HttpResponse } from 'msw';
import { test, expect } from './fixtures';
import { API, WS } from '../fixtures/data';
import { chats } from '../fixtures/assistant';

test('a workspace investigation uses the actual composer, source card and safe no-match state', async ({page, network}) => {
  const session = chats[0];
  let scoped = false;
  network.use(http.post(API + '/v1/assistant/investigations/messages', async ({ request }) => {
    const data = await request.json() as {question:string};
    scoped = request.headers.get('X-Workspace-Id') === WS && data.question === 'Investigate our suppliers';
    return HttpResponse.json({chat_id:session.id,
      user_message:{...session.messages[0],text:data.question},
      assistant_message:{...session.messages[1],text:'No matching evidence in these records.',cards:[
        {kind:'investigation',report:{status:'insufficient_evidence',specialists:[
          {specialty:'supply_chain',status:'no_evidence',refs:[]}],findings:[],limitations:['Not a complete company search.']}}]}},
      {status:201});
  }));
  await page.goto('/agent');
  await page.getByRole('button',{name:'Suggested questions'}).click();
  await page.getByRole('button',{name:'Investigate workspace evidence'}).click();
  await page.getByRole('textbox',{name:'Message RiskPredict'}).fill('Investigate our suppliers');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  const card = page.getByRole('article',{name:'Workspace investigation'});
  await expect(card).toBeVisible();
  expect(scoped).toBe(true);
  await card.getByText('What was checked').click();
  await expect(card.getByText('Not a complete company search.')).toBeVisible();
  await expect(page.getByText('No matching evidence in these records.')).toBeVisible();
});
