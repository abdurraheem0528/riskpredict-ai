import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ask, askResearch, getChat, MAX_TEXT, type ChatDetail, useChats } from '../../assistant/api';
import { errorText } from '../../api/errors';
import { navigate, useLocation } from '../../lib/router';

const threadPath = (id: string | null) => id ? '/agent?chat=' + encodeURIComponent(id) : '/agent';

// Conversations belong to the existing assistant. Drafts only live in this
// tab's signed-in query client, never in a URL or in persistent storage.
export function useAgentChat(ws: string, user: string) {
  const qc = useQueryClient();
  const { query } = useLocation();
  const id = query.get('chat') || null;
  const key = ['agent', user, ws];
  const draftKey = [...key, 'draft', id];
  const [drafts, setDrafts] = useState(() => new Map<string | null, string>());
  const draft = drafts.get(id) ?? qc.getQueryData<string>(draftKey) ?? '';
  const setDraft = (value: string) => {
    setDrafts((prev) => new Map(prev).set(id, value));
    qc.setQueryData(draftKey, value);
  };
  const history = useChats(ws, true);
  const detail = useQuery({
    queryKey: [...key, 'thread', id],
    queryFn: ({ signal }) => getChat(ws, id!, signal),
    enabled: !!id,
    retry: false,
  });
  const sessions = history.data?.pages.flatMap((page) => page.items) ?? [];
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [startedHere, setStartedHere] = useState<string | null>(null);
  const [delivered, setDelivered] = useState<{ chat: string; message: string } | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    setPending(null);
    setFailure(null);
    setDelivered(last => last?.chat === id ? last : null);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [id]);

  function stop() {
    if (!request.current) return;
    request.current.abort();
    request.current = null;
    setPending(null);
  }

  function open(next: string | null) {
    if (id !== next || !next) stop();
    setFailure(null);
    navigate(threadPath(next));
  }

  async function send(landed?: Promise<void>, research = false) {
    const text = draft.trim();
    if (!text || text.length > (research ? 800 : MAX_TEXT) || request.current || (id && !detail.data)) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(text);
    setFailure(null);
    try {
      const [turn] = await Promise.all([(research ? askResearch : ask)(ws, text, id, controller.signal), landed]);
      if (controller.signal.aborted) return;
      // Only discard the draft after RiskPredict has accepted the turn.
      setDraft('');
      const saved = detail.data;
      const next: ChatDetail = {
        id: turn.chat_id, title: saved?.title ?? text.slice(0, 100),
        created_at: saved?.created_at ?? turn.user_message.created_at,
        updated_at: turn.assistant_message.created_at,
        messages: [...(saved?.messages ?? []), turn.user_message, turn.assistant_message],
      };
      setDelivered({ chat: next.id, message: turn.assistant_message.id });
      qc.setQueryData([...key, 'thread', next.id], next);
      void qc.invalidateQueries({ queryKey: [ws, 'chats'] });
      if (!id) {
        setStartedHere(next.id);
        navigate(threadPath(next.id), { replace: true });
      }
    } catch (err) {
      if (!controller.signal.aborted) setFailure(errorText(err));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }

  const liveReply = delivered?.chat === id ? delivered.message : null;
  return { id, showWelcome: id === startedHere, liveReply, draft, setDraft, messages: detail.data?.messages ?? [], sessions, history, detail, pending, failure, open, send, stop };
}
