// Preview-only Agent endpoints share the established token refresh and safe error mapping.
import { authedFetch } from '../../api/client';
import { API_URL } from '../../api/config';
import { problemFrom } from '../../api/errors';

export async function previewRequest(ws: string, path: string, init: RequestInit = {}) {
  if (!path.startsWith('/v1/agent/') || path.includes('..')) throw new Error('Invalid Agent API path.');
  const h = new Headers(init.headers);
  h.set('X-Workspace-Id', ws);
  const res = await authedFetch(new Request(new URL(API_URL + path, window.location.origin), {...init, headers:h}));
  if (!res.ok) throw await problemFrom(res);
  return res;
}
export async function previewJSON<T>(ws: string, path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await previewRequest(ws,path,{method,signal,...(body === undefined ? {} :
    {headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})});
  return res.json() as Promise<T>;
}
