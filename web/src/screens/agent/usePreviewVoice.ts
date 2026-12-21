import { useCallback, useEffect, useRef, useState } from 'react';
import { canUseMicrophone, PreviewAudioCapture } from './previewVoiceAudio';
import {
  narrateVoice, sameReadTarget, speechInfo, transcribeVoice, VoiceError,
  VOICE_CLIP_SECONDS, type ReadTarget, type VoiceLanguage,
} from './previewVoiceTransport';

type VoiceState =
  | { kind: 'idle' | 'permission' | 'recording' | 'recorded' | 'transcribing' }
  | { kind: 'preparingAudio' | 'audioReady' | 'playing'; target: ReadTarget };

type LiveOperation = {
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
};
type ClipOperation = LiveOperation & {
  kind: 'clip'; phase: 'permission' | 'recording' | 'recorded' | 'transcribing';
  capture?: PreviewAudioCapture; wav?: Blob; language: VoiceLanguage;
};
type ReadOperation = LiveOperation & {
  kind: 'read'; phase: 'preparingAudio' | 'audioReady' | 'playing';
  target: ReadTarget; audio?: HTMLAudioElement; url?: string;
};
type Operation = ClipOperation | ReadOperation;

const NO_VOICE = { dictation: false, readAloud: false };
const CAPTURE_PERMISSION_MS = 30_000;
const REQUEST_MS = 20_000;
const READY_MS = 60_000;
const PLAYBACK_MS = 90_000;
const playbackAvailable = () => typeof Audio === 'function' &&
  typeof URL.createObjectURL === 'function' && typeof URL.revokeObjectURL === 'function';

function dispose(op: Operation | null) {
  if (!op) return;
  clearTimeout(op.timer);
  op.abort.abort();
  if (op.kind === 'clip') {
    op.capture?.dispose();
    op.capture = undefined;
    op.wav = undefined;
  } else {
    if (op.audio) {
      op.audio.onended = null;
      op.audio.onerror = null;
      op.audio.onloadedmetadata = null;
      op.audio.pause();
      op.audio.removeAttribute('src');
      op.audio.load();
      op.audio = undefined;
    }
    if (op.url) URL.revokeObjectURL(op.url);
    op.url = undefined;
  }
}

function serviceMessage(error: unknown, mode: 'dictation' | 'read-aloud') {
  if (error instanceof VoiceError && error.status === 429) {
    return 'The preview speech limit was reached. Text chat still works.';
  }
  if (error instanceof VoiceError && (error.status === 403 || error.status === 404)) {
    return 'Speech is not available for this item or workspace.';
  }
  return mode === 'dictation'
    ? 'Could not transcribe this recording. You can still type your message.'
    : 'Could not prepare this audio. The reply is still available as text.';
}

export function usePreviewVoice({ enabled, workspaceId, scopeKey, onTranscript, language = 'en-US' }: {
  enabled: boolean;
  workspaceId: string;
  /** Must change when user, workspace or chat changes. Used only to abort in-flight work. */
  scopeKey: string;
  /** Insert into editable draft only. Do not submit or initiate an assistant request. */
  onTranscript: (text: string) => void;
  language?: VoiceLanguage;
}) {
  const [availability, setAvailability] = useState(NO_VOICE);
  const [state, setState] = useState<VoiceState>({ kind: 'idle' });
  const [notice, setNotice] = useState('');
  const [micOpened, setMicOpened] = useState(false);
  const active = useRef<Operation | null>(null);
  const onText = useRef(onTranscript);
  useEffect(() => { onText.current = onTranscript; }, [onTranscript]);

  const cancel = useCallback((message = '') => {
    const previous = active.current;
    active.current = null;
    dispose(previous);
    setState({ kind: 'idle' });
    setNotice(message);
  }, []);

  const discardDictation = useCallback(() => {
    if (active.current?.kind === 'clip') cancel();
  }, [cancel]);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setAvailability(NO_VOICE);
    setMicOpened(false);
    if (enabled && workspaceId) {
      timer = setTimeout(() => abort.abort(), REQUEST_MS);
      void speechInfo(workspaceId, abort.signal).then(info => {
        if (abort.signal.aborted) return;
        setAvailability({
          dictation: info.dictation && canUseMicrophone(),
          readAloud: info.readAloud && playbackAvailable(),
        });
      }).catch(() => undefined).finally(() => clearTimeout(timer));
    }
    return () => { clearTimeout(timer); abort.abort(); };
  }, [enabled, workspaceId]);

  useEffect(() => {
    cancel();
    const hide = () => { if (active.current) cancel('Voice was canceled when you left this page.'); };
    const visibility = () => { if (document.visibilityState === 'hidden') hide(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    return () => {
      const previous = active.current;
      active.current = null;
      dispose(previous);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
    };
  }, [enabled, workspaceId, scopeKey, language, cancel]);

  function clearAsReady(op: ClipOperation) {
    if (active.current !== op) return;
    if (op.phase === 'permission') { cancel('No recording was sent.'); return; }
    if (op.phase !== 'recording') return;
    clearTimeout(op.timer);
    let wav: Blob | null;
    try { wav = op.capture?.finish() ?? null; }
    catch { cancel('Could not prepare the recording. Try again or type your message.'); return; }
    op.capture = undefined;
    if (!wav) { cancel('Hold a little longer to record. No audio was sent.'); return; }
    op.phase = 'recorded';
    op.wav = wav;
    op.timer = setTimeout(() => {
      if (active.current === op) cancel('The unsent recording was discarded.');
    }, READY_MS);
    setState({ kind: 'recorded' });
  }

  function startDictation(confirmed: true) {
    if (confirmed !== true || !enabled || !availability.dictation || document.visibilityState === 'hidden' || active.current) return;
    const op: ClipOperation = { kind: 'clip', phase: 'permission', abort: new AbortController(), language };
    active.current = op;
    setNotice('');
    setState({ kind: 'permission' });
    op.timer = setTimeout(() => {
      if (active.current === op) cancel('Microphone access timed out. No audio was sent.');
    }, CAPTURE_PERMISSION_MS);
    const capture = op.capture = new PreviewAudioCapture({
      started: () => {
        if (active.current !== op) return;
        clearTimeout(op.timer);
        op.phase = 'recording';
        setMicOpened(true);
        op.timer = setTimeout(() => clearAsReady(op), VOICE_CLIP_SECONDS * 1000);
        setState({ kind: 'recording' });
      },
      capped: () => clearAsReady(op),
      ended: () => { if (active.current === op) cancel('The microphone stopped. No audio was sent.'); },
    });
    void capture.open().catch((error: unknown) => {
      if (active.current !== op) return;
      cancel(error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
        ? 'Microphone permission was denied. You can still type your message.'
        : 'Could not use this microphone. You can still type your message.');
    });
  }

  function finishDictation() {
    const op = active.current;
    if (op?.kind === 'clip') clearAsReady(op);
  }

  async function sendForTranscription(confirmed: true) {
    const op = active.current;
    if (confirmed !== true || !enabled || !op || op.kind !== 'clip' || op.phase !== 'recorded' || !op.wav) return;
    const wav = op.wav;
    op.wav = undefined;
    op.phase = 'transcribing';
    clearTimeout(op.timer);
    setState({ kind: 'transcribing' });
    op.timer = setTimeout(() => {
      if (active.current === op) cancel('Transcription took too long. You can still type your message.');
    }, REQUEST_MS);
    try {
      const transcript = await transcribeVoice(workspaceId, wav, op.language, op.abort.signal);
      if (active.current !== op || op.abort.signal.aborted) return;
      if (!transcript) { cancel('No clear speech was heard. Try again or type your message.'); return; }
      cancel('Dictation added to your draft. Review it before sending.');
      onText.current(transcript);
    } catch (error) {
      if (active.current === op) cancel(serviceMessage(error, 'dictation'));
    }
  }

  async function prepareReadAloud(target: ReadTarget, confirmed: true) {
    if (confirmed !== true || !enabled || !availability.readAloud || document.visibilityState === 'hidden' || active.current) return;
    const op: ReadOperation = { kind: 'read', phase: 'preparingAudio', target, abort: new AbortController() };
    active.current = op;
    setNotice('');
    setState({ kind: op.phase, target });
    op.timer = setTimeout(() => {
      if (active.current === op) cancel('Preparing the audio took too long.');
    }, REQUEST_MS);
    try {
      const mp3 = await narrateVoice(workspaceId, target, language, op.abort.signal);
      if (active.current !== op || op.abort.signal.aborted) return;
      op.url = URL.createObjectURL(mp3);
      const audio = op.audio = new Audio();
      audio.preload = 'none';
      audio.src = op.url;
      const done = () => { if (active.current === op) cancel(); };
      const bad = () => { if (active.current === op) cancel('Could not play this audio. You can still read the reply.'); };
      audio.onended = done;
      audio.onerror = bad;
      audio.onloadedmetadata = () => {
        if (!Number.isFinite(audio.duration) || audio.duration > PLAYBACK_MS / 1000) bad();
      };
      clearTimeout(op.timer);
      op.timer = setTimeout(() => {
        if (active.current === op) cancel('The prepared audio was discarded.');
      }, READY_MS);
      op.phase = 'audioReady';
      setState({ kind: op.phase, target });
    } catch (error) {
      if (active.current === op) cancel(serviceMessage(error, 'read-aloud'));
    }
  }

  function playReadAloud(target: ReadTarget) {
    const op = active.current;
    if (!enabled || !op || op.kind !== 'read' || op.phase !== 'audioReady' ||
        !sameReadTarget(target, op.target) || !op.audio) return;
    clearTimeout(op.timer);
    op.phase = 'playing';
    setState({ kind: op.phase, target });
    op.timer = setTimeout(() => {
      if (active.current === op) cancel('Playback reached the preview time limit.');
    }, PLAYBACK_MS);
    const fail = () => {
      if (active.current === op) cancel('Could not play this audio. You can still read the reply.');
    };
    try { void op.audio.play().catch(fail); }
    catch { fail(); }
  }

  return {
    available: enabled ? availability : NO_VOICE,
    state,
    notice,
    micOpened,
    cancel,
    discardDictation,
    startDictation,
    finishDictation,
    sendForTranscription,
    prepareReadAloud,
    playReadAloud,
  };
}

export type PreviewVoice = ReturnType<typeof usePreviewVoice>;
