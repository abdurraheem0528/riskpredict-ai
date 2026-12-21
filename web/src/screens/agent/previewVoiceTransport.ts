import { requireAccessToken } from '../../api/auth';
import { API_URL } from '../../api/config';
import { wsh } from '../../api/workspace';

export const VOICE_CLIP_SECONDS = 25;
export const VOICE_READ_CHARS = 800;
export const VOICE_LANGUAGES = ['en-US', 'en-GB', 'ur-PK'] as const;
export type VoiceLanguage = typeof VOICE_LANGUAGES[number];
export type ReadTarget = { chatId: string; messageId: string };
export const sameReadTarget = (a: ReadTarget, b: ReadTarget) => a.chatId === b.chatId && a.messageId === b.messageId;

const PREFIX = '/v1/agent/voice';
const MAX_MP3 = 2 * 1024 * 1024;
const MAX_JSON = 32 * 1024;
const MAX_TEXT = 4500;

export class VoiceError extends Error {
  constructor(public readonly status: number) {
    super('Preview voice is unavailable.');
  }
}

async function speechFetch(workspaceId: string, path: string, init: RequestInit, signal: AbortSignal) {
  const token = await requireAccessToken();
  signal.throwIfAborted();
  const response = await fetch(API_URL + PREFIX + path, {
    ...init,
    headers: {
      ...init.headers,
      ...wsh(workspaceId),
      Authorization: `Bearer ${token}`,
    },
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new VoiceError(response.status);
  }
  return response;
}

async function boundedBody(response: Response, max: number, expectedType: string): Promise<ArrayBuffer> {
  const size = Number(response.headers.get('Content-Length') ?? '0');
  if (response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== expectedType ||
      !Number.isFinite(size) || size < 0 || size > max || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    throw new VoiceError(502);
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > max) throw new VoiceError(502);
      parts.push(part.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!length) throw new VoiceError(502);
  const body = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
  return body.buffer;
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const body = await boundedBody(response, MAX_JSON, 'application/json');
  const value: unknown = JSON.parse(new TextDecoder().decode(body));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new VoiceError(502);
  return value as Record<string, unknown>;
}

export async function speechInfo(workspaceId: string, signal: AbortSignal) {
  const info = await json(await speechFetch(workspaceId, '', {}, signal));
  const modes: unknown[] = Array.isArray(info.modes) ? info.modes : [];
  return {
    dictation: info.configured === true && modes.includes('dictation'),
    readAloud: info.configured === true && modes.includes('read_aloud'),
  };
}

export async function transcribeVoice(workspaceId: string, wav: Blob, language: VoiceLanguage, signal: AbortSignal) {
  const query = new URLSearchParams({ language, consent: 'true' });
  const value = await json(await speechFetch(workspaceId, '/transcribe?' + query, {
    method: 'POST', headers: { 'Content-Type': 'audio/wav', Accept: 'application/json' }, body: wav,
  }, signal));
  if (value.language !== language) throw new VoiceError(502);
  if (value.status === 'no_match' && value.text === null) return null;
  if (value.status !== 'transcribed' || typeof value.text !== 'string' || value.text.length > MAX_TEXT || !value.text.trim()) {
    throw new VoiceError(502);
  }
  return value.text.trim();
}

export async function narrateVoice(workspaceId: string, target: ReadTarget, language: VoiceLanguage, signal: AbortSignal) {
  const response = await speechFetch(workspaceId, '/read-aloud', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ chat_id: target.chatId, message_id: target.messageId, language, consent: true }),
  }, signal);
  const data = await boundedBody(response, MAX_MP3, 'audio/mpeg');
  const first = new Uint8Array(data, 0, Math.min(data.byteLength, 4));
  if (first.length < 4 ||
      !((first[0] === 73 && first[1] === 68 && first[2] === 51) || (first[0] === 255 && (first[1] & 224) === 224))) {
    throw new VoiceError(502);
  }
  return new Blob([data], { type: 'audio/mpeg' });
}
