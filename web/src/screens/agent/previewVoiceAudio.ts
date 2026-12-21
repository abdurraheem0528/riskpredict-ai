import captureModule from './previewVoiceCapture.js?url&no-inline';
import { VOICE_CLIP_SECONDS } from './previewVoiceTransport';

export const PCM_RATE = 16000;
export const MAX_PCM_FRAMES = VOICE_CLIP_SECONDS * PCM_RATE;

export function encodeVoiceWav(input: Float32Array, rate: number): ArrayBuffer {
  if (!Number.isFinite(rate) || rate < 8000 || rate > 192000 || input.length > Math.ceil(rate * VOICE_CLIP_SECONDS)) {
    throw new RangeError('Invalid voice sample rate or length.');
  }
  const ratio = rate / PCM_RATE;
  const length = Math.min(MAX_PCM_FRAMES, Math.floor(input.length / ratio));
  if (!length) throw new RangeError('No voice frames.');
  const bytes = new ArrayBuffer(44 + length * 2);
  const out = new DataView(bytes);
  const ascii = (at: number, text: string) => [...text].forEach((char, i) => out.setUint8(at + i, char.charCodeAt(0)));
  ascii(0, 'RIFF'); out.setUint32(4, bytes.byteLength - 8, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, PCM_RATE, true); out.setUint32(28, PCM_RATE * 2, true);
  out.setUint16(32, 2, true); out.setUint16(34, 16, true); ascii(36, 'data');
  out.setUint32(40, length * 2, true);
  // Area-average while downsampling; interpolate if a slow input device produced less than 16 kHz.
  for (let i = 0; i < length; i++) {
    const start = i * ratio;
    let sample = 0;
    if (ratio <= 1) {
      const left = Math.floor(start);
      const fraction = start - left;
      sample = input[left] * (1 - fraction) + input[Math.min(left + 1, input.length - 1)] * fraction;
    } else {
      const end = Math.min((i + 1) * ratio, input.length);
      for (let j = Math.floor(start); j < end; j++) {
        sample += input[j] * (Math.min(end, j + 1) - Math.max(start, j));
      }
      sample /= end - start;
    }
    const safe = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    out.setInt16(44 + i * 2, Math.round(safe < 0 ? safe * 32768 : safe * 32767), true);
  }
  return bytes;
}

type CaptureEvents = {
  started: () => void;
  capped: () => void;
  ended: () => void;
};

export function canUseMicrophone() {
  return globalThis.isSecureContext === true && typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof globalThis.AudioContext === 'function' && typeof globalThis.AudioWorkletNode === 'function';
}

export class PreviewAudioCapture {
  private context?: AudioContext;
  private stream?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private node?: AudioWorkletNode;
  private silent?: GainNode;
  private chunks: Float32Array[] = [];
  private length = 0;
  private rate = 0;
  private disposed = false;

  constructor(private readonly events: CaptureEvents) {}

  async open() {
    if (this.disposed || !canUseMicrophone()) throw new Error('Microphone unavailable.');
    // Create/resume audio during the user's gesture, before awaiting the native permission prompt.
    const context = this.context = new AudioContext();
    const resumed = context.resume().then(() => true, () => false);
    const stream = await navigator.mediaDevices.getUserMedia({
      video: false, audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true },
    });
    if (this.disposed) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    const tracks = stream.getAudioTracks();
    if (!tracks.length || tracks.some(track => track.readyState === 'ended')) throw new Error('Microphone unavailable.');
    tracks.forEach(track => track.addEventListener('ended', this.events.ended));
    if (!context.audioWorklet) throw new Error('Microphone unavailable.');
    await context.audioWorklet.addModule(captureModule);
    if (!await resumed) throw new Error('Microphone unavailable.');
    if (this.disposed) return;
    if (context.sampleRate < 8000 || context.sampleRate > 192000) throw new Error('Microphone unavailable.');
    this.rate = context.sampleRate;
    const source = this.source = context.createMediaStreamSource(stream);
    const node = this.node = new AudioWorkletNode(context, 'riskpredict-preview-voice-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
    });
    const silent = this.silent = context.createGain();
    silent.gain.value = 0;
    node.port.onmessage = ({ data }) => {
      if (this.disposed) return;
      if (data === 'cap') { this.events.capped(); return; }
      if (!(data instanceof Float32Array) || !data.length || data.length > 512) return;
      const left = Math.floor(this.rate * VOICE_CLIP_SECONDS) - this.length;
      if (left <= 0) return;
      const safe = data.length > left ? data.slice(0, left) : data;
      this.chunks.push(safe);
      this.length += safe.length;
    };
    node.onprocessorerror = this.events.ended;
    source.connect(node);
    node.connect(silent);
    silent.connect(context.destination);
    this.events.started();
  }

  finish(): Blob | null {
    const length = this.length;
    const rate = this.rate;
    const chunks = this.chunks;
    this.dispose();
    if (!length || !rate || length < rate * 0.125) return null;
    const frames = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) { frames.set(chunk, offset); offset += chunk.length; }
    return new Blob([encodeVoiceWav(frames, rate)], { type: 'audio/wav' });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.chunks = [];
    this.length = 0;
    this.stream?.getTracks().forEach(track => {
      track.removeEventListener('ended', this.events.ended);
      track.stop();
    });
    this.stream = undefined;
    if (this.node) {
      this.node.onprocessorerror = null;
      this.node.port.onmessage = null;
      this.node.port.close();
    }
    this.source?.disconnect();
    this.node?.disconnect();
    this.silent?.disconnect();
    if (this.context?.state !== 'closed') void this.context?.close().catch(() => undefined);
    this.source = undefined;
    this.node = undefined;
    this.silent = undefined;
    this.context = undefined;
  }
}
