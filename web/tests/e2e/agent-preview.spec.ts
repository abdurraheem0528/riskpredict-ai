import { http, HttpResponse } from 'msw';
import { test, expect } from './fixtures';
import { API, WS } from '../fixtures/data';

test('builds a read-only review without running a hypothetical', async ({page, network}) => {
  const postRequests: string[] = [];
  network.use(
    http.get(API+'/v1/agent/everything/scenario-catalog', () =>
      HttpResponse.json({items:[{id:'suez',name:'Suez Canal'}],executes_action:false})),
    http.post(API+'/v1/agent/everything/plan', async ({request}) => {
      postRequests.push(new URL(request.url).pathname);
      expect(request.headers.get('X-Workspace-Id')).toBe(WS);
      expect(await request.json()).toEqual({objective:'Review shipping exposure',scenario_catalog_id:'suez'});
      return HttpResponse.json({
        status:'insufficient_risk_evidence',objective:'Review shipping exposure',as_of:'2026-12-21T00:00:00Z',
        top_stories:[],selected_risk:null,evidence:[],
        source_coverage:{total:0,errors:0,without_recorded_sync:0,sampling:'Recorded data only.'},
        comparison:{state:'not_requested'},scenario_draft:{name:'What if Suez Canal closes?',
          state:'draft_needs_severity',limitations:['This is hypothetical, not an active incident.']},
        steps:[{label:'Review the assumptions in the simulator',href:'/scenarios',basis:['catalog:suez']}],
        limitations:['No matching stored risks.'],executes_action:false,persisted:false,
      });
    }),
    http.post(API+'/v1/scenarios', ({request}) => {
      postRequests.push(new URL(request.url).pathname);
      return HttpResponse.error();
    }),
  );
  await page.goto('/agent');
  await page.getByRole('button',{name:'Suggested questions'}).click();
  await page.getByRole('button',{name:'Plan a workspace review'}).click();
  const form = page.getByRole('region',{name:'Workspace review plan'});
  await form.getByLabel('Review objective').fill('Review shipping exposure');
  await form.getByLabel('Hypothetical closure (optional)').selectOption('suez');
  await form.getByRole('button',{name:'Build review plan'}).click();
  const result = form.getByRole('article',{name:'Read-only review result'});
  await expect(result.getByText('What if Suez Canal closes?')).toBeVisible();
  await expect(result.getByText('Read-only outline. No changes were saved and no scenario ran.')).toBeVisible();
  expect(postRequests).toEqual(['/v1/agent/everything/plan']);
});
