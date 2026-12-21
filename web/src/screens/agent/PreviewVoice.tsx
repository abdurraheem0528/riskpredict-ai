import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { AgentIcon } from './AgentIcon';
import { sameReadTarget, VOICE_READ_CHARS } from './previewVoiceTransport';
import type { PreviewVoice } from './usePreviewVoice';

export function PreviewVoiceNotice({ voice }: { voice: PreviewVoice }) {
  return <span className={voice.notice ? 'ag-note' : undefined} role="status" aria-live="polite">{voice.notice}</span>;
}

/** Composer extension; uses existing Agent tools, popover and quiet text styles. */
export function PreviewDictationControl({ voice }: { voice: PreviewVoice }) {
  const [open, setOpen] = useState(false);
  const { discardDictation } = voice;
  useEffect(() => discardDictation, [discardDictation]);
  const held = useRef<number | null>(null);
  const heldClick = useRef(false);
  const hint = useId();
  const panel = useId();
  const kind = voice.state.kind;
  if (!voice.available.dictation) return null;
  const live = kind === 'permission' || kind === 'recording';
  const speechBusy = 'target' in voice.state;
  const close = () => {
    held.current = null;
    heldClick.current = false;
    if (!speechBusy) voice.cancel();
    setOpen(false);
  };
  function hold(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || held.current !== null) return;
    heldClick.current = false;
    if (!voice.micOpened || kind !== 'idle') return;
    held.current = event.pointerId;
    heldClick.current = true;
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* The browser canceled this pointer. */ }
    voice.startDictation(true);
  }
  function release(event: PointerEvent<HTMLButtonElement>) {
    if (held.current !== event.pointerId) return;
    held.current = null;
    voice.finishDictation();
  }
  function cancelHold(event: PointerEvent<HTMLButtonElement>) {
    if (held.current !== event.pointerId) return;
    held.current = null;
    voice.cancel('Recording canceled. No audio was sent.');
  }

  return <span className="ag-anchor" onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); close(); }
  }}>
    <button type="button" className="ag-tool" aria-label="Dictation" title="Dictation"
      aria-expanded={open} aria-controls={open ? panel : undefined} disabled={speechBusy}
      onClick={() => { if (open) close(); else setOpen(true); }}>
      <AgentIcon name="mic" />
    </button>
    {open && !speechBusy && <div id={panel} className="ag-pop ag-up ag-end ag-wide" role="group" aria-label="Preview dictation">
      <span className="ag-note" id={hint}>Record up to 25 seconds. Audio is sent to Azure Speech only if you choose Transcribe.</span>
      {(live || kind === 'idle') &&
        <button type="button" aria-describedby={hint} style={{ touchAction: 'none', userSelect: 'none' }}
          onPointerDown={hold} onPointerUp={release}
          onPointerCancel={cancelHold} onLostPointerCapture={cancelHold}
          onClick={event => {
            if (event.detail !== 0 && heldClick.current) { heldClick.current = false; return; }
            if (live) voice.finishDictation(); else voice.startDictation(true);
          }}>
          {kind === 'permission' ? 'Waiting for microphone…' : live ? 'Stop recording'
            : voice.micOpened ? 'Hold to record (keyboard: activate)' : 'Start recording'}
        </button>}
      {kind === 'recorded' && <button type="button" onClick={() => void voice.sendForTranscription(true)}>Transcribe</button>}
      {kind === 'transcribing' && <span className="ag-note" role="status">Transcribing…</span>}
      <button type="button" onClick={close}>{kind === 'idle' ? 'Close' : 'Cancel dictation'}</button>
    </div>}
  </span>;
}

export function PreviewReadAloudButton({ voice, chatId, messageId, text }: {
  voice: PreviewVoice; chatId: string | null; messageId: string; text: string;
}) {
  const [confirm, setConfirm] = useState(false);
  const panel = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  if (!voice.available.readAloud || !chatId || !text.trim() || [...text.trim()].length > VOICE_READ_CHARS) return null;
  const target = { chatId, messageId };
  const current = 'target' in voice.state && sameReadTarget(target, voice.state.target) ? voice.state.kind : null;
  const preparing = current === 'preparingAudio';
  const ready = current === 'audioReady';
  const playing = current === 'playing';
  const toggle = () => {
    if (ready) voice.playReadAloud(target);
    else if (playing || preparing) voice.cancel();
    else setConfirm(v => !v);
  };
  const anchorLeft = confirm ? anchor.current?.getBoundingClientRect().left : undefined;
  const panelWidth = confirm ? Math.min(365, Math.max(0, window.innerWidth - 24)) : undefined;
  const left = anchorLeft !== undefined && panelWidth !== undefined
    ? Math.min(0, window.innerWidth - 12 - anchorLeft - panelWidth) : undefined;
  return <span className="ag-anchor" ref={anchor} onKeyDown={event => {
    if (event.key !== 'Escape' || !(confirm || current)) return;
    event.stopPropagation();
    if (current) voice.cancel(); else setConfirm(false);
  }}>
    <button type="button" className="ag-tool" aria-label={ready ? 'Play reply audio' : playing ? 'Stop reading aloud'
      : preparing ? 'Cancel preparing reply audio' : 'Read aloud'}
      title={ready ? 'Play' : playing ? 'Stop' : preparing ? 'Cancel audio' : 'Read aloud'}
      aria-expanded={confirm || undefined} aria-controls={confirm ? panel : undefined}
      disabled={!current && voice.state.kind !== 'idle'} onClick={toggle}>
      <AgentIcon name={playing ? 'stop' : 'wave'} size={15} />
    </button>
    {confirm && !current && voice.state.kind === 'idle' && <div id={panel} className="ag-pop ag-up ag-wide" style={{ left, width: panelWidth }} role="group" aria-label="Preview read aloud">
      <span className="ag-note">This reply is sent to Azure Speech to prepare audio.</span>
      <button type="button" onClick={() => { setConfirm(false); void voice.prepareReadAloud(target, true); }}>Prepare audio</button>
      <button type="button" onClick={() => setConfirm(false)}>Cancel</button>
    </div>}
    {preparing && <span className="ag-note" role="status">Preparing audio…</span>}
  </span>;
}
