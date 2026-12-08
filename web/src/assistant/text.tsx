// A reply's text as plain words: the server removes Markdown before saving (api/assistant/plain.py),
// but replies saved before that still carry "**", "#" and backticks. Display only: numbers are
// never read from the text (they come from the cards).

const HEADING = /^[ \t]{0,3}#{1,6}[ \t]+/gm;
const BULLET = /^([ \t]*)[*•][ \t]+/gm;
const BOLD = /\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/g;
const BOLD_U = /(?<!\w)__(?=\S)([^\n]+?)(?<=\S)__(?!\w)/g;
const ITALIC = /(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![\w*])/g;
const ITALIC_U = /(?<!\w)_(?=[^\s_])([^_\n]+?)(?<=[^\s_])_(?!\w)/g;
const CODE = /(`+)([^`\n]+?)\1/g;

/** The same markers the server removes: bold, italic, headings, backticks; `* ` and `• ` lists become `- `. */
export function plainText(s: string): string {
  return s
    .replace(HEADING, '')
    .replace(BULLET, '$1- ')
    .replace(CODE, '$2')
    .replace(BOLD, '$1')
    .replace(BOLD_U, '$1')
    .replace(ITALIC, '$1')
    .replace(ITALIC_U, '$1')
    .replace(/\*\*/g, '');
}

export type Block = { k: 'p'; text: string } | { k: 'list'; items: string[] };

/** Paragraphs, and runs of `- ` lines as one list. */
export function textBlocks(s: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    const t = para.join('\n').trim();
    if (t) out.push({ k: 'p', text: t });
    para = [];
  };
  for (const line of plainText(s).split('\n')) {
    const m = /^\s*- +(.*)$/.exec(line);
    if (m) {
      flush();
      const last = out[out.length - 1];
      if (last?.k === 'list') last.items.push(m[1]);
      else out.push({ k: 'list', items: [m[1]] });
    } else para.push(line);
  }
  flush();
  return out;
}

/** A reply's or the briefing's text: plain words, and `- ` lines as a simple list. */
export function ReplyText({ text }: { text: string }) {
  const blocks = textBlocks(text);
  if (blocks.every((b) => b.k === 'p')) return <p className="cbody">{plainText(text)}</p>;
  return (
    <div className="cbody ctext">
      {blocks.map((b, i) =>
        b.k === 'p' ? (
          <p key={i}>{b.text}</p>
        ) : (
          <ul key={i} className="clist">
            {b.items.map((t, j) => <li key={j}>{t}</li>)}
          </ul>
        ),
      )}
    </div>
  );
}
