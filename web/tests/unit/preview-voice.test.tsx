import { Blob as NodeBlob } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transferableAbortController } from 'node:util';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { server } from '../setup';
import { PreviewDictationControl, PreviewReadAloudButton, PreviewVoiceNotice } from '../../src/screens/agent/PreviewVoice';
import { encodeVoiceWav, MAX_PCM_FRAMES } from '../../src/screens/agent/previewVoiceAudio';
import { usePreviewVoice } from '../../src/screens/agent/usePreviewVoice';

vi.mock('../../src/api/auth', () => ({ requireAccessToken: vi.fn(async () => 'synthetic-access-token') }));
const API = 'http://api.test/v1/agent/voice';
const can = { configured: true, modes: ['dictation', 'read_aloud'] };

function Harness({ scope = 'one', enabled = true, showMic = true, onTranscript = () => {} }: {
  scope?: string; enabled?: boolean; showMic?: boolean; onTranscript?: (text: string) => void;
}) {
  const voice = usePreviewVoice({ enabled, workspaceId: 'fixture-workspace', scopeKey: scope, onTranscript });
  return <form onSubmit={e => { e.preventDefault(); throw new Error('Voice must not submit a message'); }}>
    {showMic && <PreviewDictationControl voice={voice} />}
    <PreviewReadAloudButton voice={voice} chatId="fixture-chat" messageId="fixture-message" text="Synthetic demo reply." />
    <PreviewVoiceNotice voice={voice} />
  </form>;
}

class FakeTrack extends EventTarget {
  readyState = 'live';
  stop = vi.fn();
}

function fakeMedia() {
  const track = new FakeTrack();
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } };
}

const media = vi.fn();
const audioPermission = navigator.mediaDevices;
const originalNewUrl = URL.createObjectURL;
const originalRevokeUrl = URL.revokeObjectURL;
const gain = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
const src = { connect: vi.fn(), disconnect: vi.fn() };
const closeContext = vi.fn(async () => {});
const loadModule = vi.fn(async () => {});

class FakeContext {
  sampleRate = 16000;
  state = 'running';
  audioWorklet = { addModule: loadModule };
  destination = {};
  resume = vi.fn(async () => {});
  close = closeContext;
  createMediaStreamSource = () => src;
  createGain = () => gain;
}

class FakeNode {
  static current: FakeNode | null = null;
  port = { onmessage: null as ((event: { data: unknown }) => void) | null, close: vi.fn() };
  onprocessorerror: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  constructor() { FakeNode.current = this; }
}

class FakeAudio {
  static current: FakeAudio | null = null;
  preload = '';
  src = '';
  duration = 0;
  pause = vi.fn();
  load = vi.fn();
  play = vi.fn(async () => {});
  removeAttribute = vi.fn();
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onloadedmetadata: (() => void) | null = null;
  constructor() { FakeAudio.current = this; }
}

const newUrl = vi.fn(() => 'blob:synthetic-private-mp3');
const revokeUrl = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('AbortController', transferableAbortController);
  vi.stubGlobal('Blob', NodeBlob);
  FakeAudio.current = null;
  FakeNode.current = null;
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioWorkletNode', FakeNode);
  vi.stubGlobal('Audio', FakeAudio);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: media } });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: newUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl });
  server.use(http.get(API, ({ request }) => {
    expect(request.headers.get('Authorization')).toBe('Bearer synthetic-access-token');
    expect(request.headers.get('X-Workspace-Id')).toBe('fixture-workspace');
    return HttpResponse.json(can);
  }));
});

afterEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: audioPermission });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalNewUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeUrl });
  vi.unstubAllGlobals();
});

async function openDictation() {
  fireEvent.click(await screen.findByRole('button', { name: 'Dictation' }));
  expect(screen.getByText(/only if you choose Transcribe/)).toBeInTheDocument();
}

function addPcmBlocks(count = 4) {
  for (let i = 0; i < count; i++) {
    FakeNode.current?.port.onmessage?.({ data: new Float32Array(512).fill(0.5) });
  }
}

function mp3() {
  return new HttpResponse(Uint8Array.from([73, 68, 51, 4, 0, 0, 0]), { headers: { 'Content-Type': 'audio/mpeg' } });
}

it('encodes real RIFF mono PCM16 at 16 kHz, not the device sample rate', () => {
  const source = new Float32Array(480).map((_, i) => i < 240 ? -1 : 1);
  const view = new DataView(encodeVoiceWav(source, 48000));
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));
  expect(tag(0)).toBe('RIFF');
  expect(tag(8)).toBe('WAVE');
  expect(tag(36)).toBe('data');
  expect(view.getUint32(4, true)).toBe(view.byteLength - 8);
  expect(view.getUint16(20, true)).toBe(1);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint32(24, true)).toBe(16000);
  expect(view.getUint32(28, true)).toBe(32000);
  expect(view.getUint16(34, true)).toBe(16);
  expect(view.getUint32(40, true)).toBe(320);
  expect(view.getInt16(44, true)).toBe(-32768);
  expect(view.getInt16(view.byteLength - 2, true)).toBe(32767);
  expect(encodeVoiceWav(new Float32Array(MAX_PCM_FRAMES), 16000).byteLength).toBe(800044);
  expect(() => encodeVoiceWav(new Float32Array(MAX_PCM_FRAMES + 1), 16000)).toThrow(RangeError);
});

it('does not request microphone permission or voice capability outside the preview opt-in', () => {
  const check = vi.fn();
  server.use(http.get(API, () => { check(); return HttpResponse.json(can); }));
  render(<Harness enabled={false} />);
  expect(screen.queryByRole('button', { name: 'Dictation' })).not.toBeInTheDocument();
  expect(check).not.toHaveBeenCalled();
  expect(media).not.toHaveBeenCalled();
});

it('records only after consent and releases hardware before transcribing into an editable draft', async () => {
  const fake = fakeMedia();
  const onTranscript = vi.fn();
  let uploads = 0;
  media.mockResolvedValueOnce(fake.stream);
  server.use(http.post(API + '/transcribe', async ({ request }) => {
    uploads++;
    expect(new URL(request.url).searchParams.get('consent')).toBe('true');
    expect(request.headers.get('Content-Type')).toBe('audio/wav');
    expect(request.headers.get('X-Workspace-Id')).toBe('fixture-workspace');
    const wav = new DataView(await request.arrayBuffer());
    expect(wav.getUint32(24, true)).toBe(16000);
    expect(wav.getInt16(44, true)).toBe(16384);
    return HttpResponse.json({ status: 'transcribed', text: 'A draft only.', language: 'en-US' });
  }));
  render(<Harness onTranscript={onTranscript} />);
  await openDictation();
  expect(media).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  fireEvent.click(await (async () => {
    const stop = await screen.findByRole('button', { name: 'Stop recording' });
    addPcmBlocks();
    return stop;
  })());
  expect(gain.gain.value).toBe(0);
  expect(loadModule).toHaveBeenCalled();
  expect(fake.track.stop).toHaveBeenCalledOnce();
  expect(closeContext).toHaveBeenCalledOnce();
  expect(uploads).toBe(0);
  expect(onTranscript).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Transcribe' }));
  await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith('A draft only.'));
  expect(uploads).toBe(1);
  expect(screen.getByText(/Review it before sending/)).toBeInTheDocument();
});

it('cancels pending native permission, releases late tracks, and never uploads', async () => {
  const late = fakeMedia();
  let giveMedia!: (stream: typeof late.stream) => void;
  media.mockImplementationOnce(() => new Promise<typeof late.stream>(resolve => { giveMedia = resolve; }));
  render(<Harness />);
  await openDictation();
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel dictation' }));
  await act(async () => { giveMedia(late.stream); });
  expect(late.track.stop).toHaveBeenCalledOnce();
  expect(closeContext).toHaveBeenCalledOnce();
  expect(loadModule).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Transcribe' })).not.toBeInTheDocument();
});

it('stops at the worklet cap and discards an unsent clip on chat switch', async () => {
  const first = fakeMedia();
  media.mockResolvedValueOnce(first.stream);
  const { rerender } = render(<Harness />);
  await openDictation();
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  await screen.findByRole('button', { name: 'Stop recording' });
  act(() => {
    addPcmBlocks();
    FakeNode.current?.port.onmessage?.({ data: 'cap' });
  });
  expect(screen.getByRole('button', { name: 'Transcribe' })).toBeInTheDocument();
  expect(first.track.stop).toHaveBeenCalledOnce();
  rerender(<Harness scope="another-chat" />);
  expect(screen.queryByRole('button', { name: 'Transcribe' })).not.toBeInTheDocument();
  expect(closeContext).toHaveBeenCalledOnce();
});

it('leaves the user a typed option if the browser denies their microphone', async () => {
  media.mockRejectedValueOnce(new DOMException('fixture denied', 'NotAllowedError'));
  render(<Harness />);
  await openDictation();
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  expect(await screen.findByText(/Microphone permission was denied/)).toBeInTheDocument();
  expect(closeContext).toHaveBeenCalledOnce();
});

it('requires separate narration consent and playback, then revokes the private MP3 on end', async () => {
  const requestBody = vi.fn();
  server.use(http.post(API + '/read-aloud', async ({ request }) => {
    requestBody(await request.json());
    return mp3();
  }));
  render(<Harness />);
  fireEvent.click(await screen.findByRole('button', { name: 'Read aloud' }));
  expect(requestBody).not.toHaveBeenCalled();
  expect(screen.getByText(/sent to Azure Speech/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audio' }));
  const play = await screen.findByRole('button', { name: 'Play reply audio' });
  expect(requestBody).toHaveBeenCalledExactlyOnceWith({
    chat_id: 'fixture-chat', message_id: 'fixture-message', language: 'en-US', consent: true,
  });
  const audio = FakeAudio.current;
  expect(audio?.play).not.toHaveBeenCalled();
  fireEvent.click(play);
  expect(audio?.play).toHaveBeenCalledOnce();
  act(() => audio?.onended?.());
  expect(audio?.pause).toHaveBeenCalledOnce();
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:synthetic-private-mp3');
});

it('discards narration on navigation without playing a single frame of audio', async () => {
  server.use(http.post(API + '/read-aloud', () => mp3()));
  const { rerender } = render(<Harness />);
  fireEvent.click(await screen.findByRole('button', { name: 'Read aloud' }));
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audio' }));
  await screen.findByRole('button', { name: 'Play reply audio' });
  rerender(<Harness scope="another-chat" />);
  expect(FakeAudio.current?.play).not.toHaveBeenCalled();
  expect(FakeAudio.current?.pause).toHaveBeenCalledOnce();
  expect(revokeUrl).toHaveBeenCalledOnce();
});

it('rejects the wrong response MIME instead of creating an audio URL', async () => {
  server.use(http.post(API + '/read-aloud', () => HttpResponse.html('<p>Not audio</p>')));
  render(<Harness />);
  fireEvent.click(await screen.findByRole('button', { name: 'Read aloud' }));
  fireEvent.click(screen.getByRole('button', { name: 'Prepare audio' }));
  expect(await screen.findByText(/Could not prepare this audio/)).toBeInTheDocument();
  expect(newUrl).not.toHaveBeenCalled();
});

it('runs the same worklet with synthetic frames and stops collecting at 25 seconds', () => {
  const source = readFileSync(resolve('src/screens/agent/previewVoiceCapture.js'), 'utf8');
  const payloads: (Float32Array | 'cap')[] = [];
  let Processor!: new () => { process: (input: Float32Array[][], output: Float32Array[][]) => boolean };
  runInNewContext(source, {
    sampleRate: 16000,
    AudioWorkletProcessor: class {
      port = { postMessage: (payload: Float32Array | 'cap') => payloads.push(payload) };
    },
    registerProcessor: (name: string, implementation: typeof Processor) => {
      expect(name).toBe('riskpredict-preview-voice-capture');
      Processor = implementation;
    },
  });
  const input = new Float32Array(128).fill(0.75);
  const speakers = new Float32Array(128);
  const processor = new Processor();
  for (let i = 0; i < 3500; i++) processor.process([[input]], [[speakers]]);
  expect(payloads.filter(p => p === 'cap')).toHaveLength(1);
  expect(payloads.reduce((total, p) => total + (p === 'cap' ? 0 : p.length), 0)).toBe(400000);
  expect(speakers.every(x => x === 0)).toBe(true);
});

it('the repeat push-to-talk gesture stops and readies audio on pointer release', async () => {
  const first = fakeMedia(), second = fakeMedia();
  media.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  render(<Harness />);
  await openDictation();
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  const stop = await screen.findByRole('button', { name: 'Stop recording' });
  addPcmBlocks();
  fireEvent.click(stop);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel dictation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Dictation' }));
  const hold = screen.getByRole('button', { name: /Hold to record/ });
  const pointer = (name: string) => {
    const event = new MouseEvent(name, { bubbles: true, button: 0 });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 19 } });
    return event;
  };
  fireEvent(hold, pointer('pointerdown'));
  const release = await screen.findByRole('button', { name: 'Stop recording' });
  addPcmBlocks();
  fireEvent(release, pointer('pointerup'));
  expect(screen.getByRole('button', { name: 'Transcribe' })).toBeInTheDocument();
  expect(second.track.stop).toHaveBeenCalledOnce();
});

it('releases the microphone if the composer replaces the voice control with Send', async () => {
  const fake = fakeMedia();
  media.mockResolvedValueOnce(fake.stream);
  const { rerender } = render(<Harness />);
  await openDictation();
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  await screen.findByRole('button', { name: 'Stop recording' });
  rerender(<Harness showMic={false} />);
  expect(fake.track.stop).toHaveBeenCalledOnce();
  expect(closeContext).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Transcribe' })).not.toBeInTheDocument();
});
