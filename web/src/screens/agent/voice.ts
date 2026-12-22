// Voice with what the browser already has (the Web Speech API): dictation into the box, and answers read aloud.
// Nothing goes to our servers. In most browsers the maker's own service turns the speech into text, so the person
// is told once. Where the browser cannot do one of them, its button is not shown.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { wordsOf } from '../../assistant/say';

// --- dictation ---------------------------------------------------------------------------------------
type Heard = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<Heard> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};
type Maker = new () => Recognition;
const maker = (): Maker | undefined => {
  const w = window as unknown as { SpeechRecognition?: Maker; webkitSpeechRecognition?: Maker };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export const canDictate = () => typeof window !== 'undefined' && !!maker();

const TOLD = 'rp.voice-told';
const told = () => { try { return localStorage.getItem(TOLD) === '1'; } catch { return false; } };
const tell = () => { try { localStorage.setItem(TOLD, '1'); } catch { /* told again next time */ } };

const PROBLEM: Record<string, string> = {
  'not-allowed': 'The microphone is off for this site. Allow it in your browser’s settings, then try again.',
  'service-not-allowed': 'This browser does not allow dictation here.',
  'audio-capture': 'No microphone was found.',
  network: 'Dictation needs a connection. Check yours and try again.',
  'no-speech': 'Nothing was heard. Try again a little closer to the microphone.',
  'language-not-supported': 'This browser cannot take dictation in your language.',
};

/** `onText` gets everything heard since the start, first as it is guessed and then as it is settled. */
export function useDictation(onText: (heard: string) => void) {
  const [listening, setListening] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const it = useRef<Recognition | null>(null);
  const say = useRef(onText);
  useEffect(() => { say.current = onText; }, [onText]);
  const stop = useCallback(() => it.current?.stop(), []);
  const start = useCallback(() => {
    const Made = maker();
    if (!Made || it.current) return;
    const r = new Made();
    it.current = r;
    r.lang = navigator.language || 'en-US';
    r.continuous = true;
    r.interimResults = true;
    const settled: string[] = [];
    r.onresult = (e) => {
      let guess = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const words = e.results[i][0].transcript;
        if (e.results[i].isFinal) settled[i] = words;
        else guess += words;
      }
      say.current([...settled, guess].map((w) => w?.trim()).filter(Boolean).join(' '));
    };
    r.onerror = (e) => { if (e.error !== 'aborted') setLine(PROBLEM[e.error] ?? 'Dictation stopped. Try again.'); };
    r.onend = () => {
      if (it.current !== r) return;
      it.current = null;
      setListening(false);
    };
    setLine(told() ? null : 'Your browser turns what you say into text. RiskPredict only gets the text you send.');
    tell();
    try {
      r.start();
      setListening(true);
    } catch {
      it.current = null;
      setLine('Dictation did not start. Try again.');
    }
  }, []);
  useEffect(() => () => {
    const r = it.current;
    it.current = null;
    r?.abort();
  }, []);
  return { listening, line, clear: useCallback(() => setLine(null), []), start, stop };
}

// --- reading aloud -------------------------------------------------------------------------------------
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

/** Sentences, joined or cut to a size every browser speaks to the end (Chrome stops a long one after some seconds). */
export function spoken(text: string): string[] {
  const out: string[] = [];
  const sentences = wordsOf(text).replace(/^\s*(?:- +|\d{1,2}[.)] +)/gm, '').replace(/([.!?])\s+/g, '$1\n').split('\n');
  for (const s of sentences.flatMap((x) => x.trim().match(/.{1,200}(?:\s|$)/g) ?? []).map((x) => x.trim())) {
    if (out.length && out[out.length - 1].length + s.length < 160) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

let speaking: string | null = null;
const watchers = new Set<() => void>();
const setSpeaking = (id: string | null) => {
  speaking = id;
  for (const w of [...watchers]) w();
};
const watch = (w: () => void) => {
  watchers.add(w);
  return () => { watchers.delete(w); };
};
export function stopSpeaking() {
  if (speaking === null) return;
  setSpeaking(null);
  window.speechSynthesis.cancel();
}
export function speak(id: string, text: string) {
  stopSpeaking();
  const parts = spoken(text);
  if (!parts.length) return;
  window.speechSynthesis.cancel(); // a queue another page left behind
  setSpeaking(id);
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    u.lang = 'en-US'; // the assistant answers in English
    const over = () => { if (speaking === id) setSpeaking(null); };
    if (i === parts.length - 1) u.onend = over;
    u.onerror = over;
    window.speechSynthesis.speak(u);
  });
}
/** The message being read aloud, if any. */
export const useSpeaking = () => useSyncExternalStore(watch, () => speaking, () => null);

// --- a spoken conversation --------------------------------------------------------------------------------
export type Talking = 'off' | 'listening' | 'thinking' | 'speaking';
const QUIET_MS = 1400; // this long without a word, and what was said is sent
const SILENCES = 3; // this many times nothing at all, and it ends by itself

/** It listens, sends what was said after a short pause, reads the answer aloud, and listens again. */
export function useSpokenChat({ send, busy, answer }: { send: (text: string) => void; busy: boolean; answer: { id: string; text: string } | null }) {
  const [mode, setMode] = useState<Talking>('off');
  const [heard, setHeard] = useState('');
  const words = useRef('');
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);
  const silences = useRef(0);
  const before = useRef<string | null>(null);
  const asked = useRef(false);
  const reading = useSpeaking();
  const voice = useDictation(useCallback((text: string) => {
    words.current = text;
    setHeard(text);
    clearTimeout(quiet.current);
    if (text) quiet.current = setTimeout(() => stopListening.current(), QUIET_MS);
  }, []));
  const stopListening = useRef(voice.stop);
  useEffect(() => { stopListening.current = voice.stop; }, [voice.stop]);
  const { start, listening } = voice;
  const listen = useCallback(() => {
    words.current = '';
    setHeard('');
    setMode('listening');
    start();
  }, [start]);
  const end = useCallback(() => {
    clearTimeout(quiet.current);
    words.current = '';
    setMode('off');
    stopListening.current();
    stopSpeaking();
  }, []);
  // The browser stopped listening: after a pause, or because nothing was said.
  const was = useRef(false);
  useEffect(() => {
    const over = was.current && !listening;
    was.current = listening;
    if (!over || mode !== 'listening') return;
    if (words.current) {
      silences.current = 0;
      before.current = answer?.id ?? null;
      asked.current = false;
      setMode('thinking');
      send(words.current);
    } else if (voice.line || ++silences.current >= SILENCES) end();
    else listen();
  }, [listening, mode, answer, send, listen, end, voice.line]);
  // The answer is there, or it is not coming.
  useEffect(() => {
    if (mode !== 'thinking') return;
    if (busy) asked.current = true;
    else if (answer && answer.id !== before.current) {
      setMode('speaking');
      speak(answer.id, answer.text);
    } else if (asked.current) end();
  }, [mode, busy, answer, end]);
  // It has finished speaking.
  const spoke = useRef(false);
  useEffect(() => {
    const over = spoke.current && reading === null;
    spoke.current = reading !== null;
    if (over && mode === 'speaking') listen();
  }, [reading, mode, listen]);
  useEffect(() => () => clearTimeout(quiet.current), []);
  return { mode, heard, line: voice.line, start: useCallback(() => { silences.current = 0; stopSpeaking(); listen(); }, [listen]), end };
}
