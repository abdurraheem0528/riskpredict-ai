// "Look again" on a research report: the screen asks the same question in the conversation, so the chat does the work.
let listener: ((text: string) => void) | null = null;

export function onLookAgain(fn: (text: string) => void): () => void {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}
export const lookAgain = (text: string) => listener?.(text);
