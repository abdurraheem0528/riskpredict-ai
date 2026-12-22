// What RiskPredict says: one to three short messages, each in its own bubble. The text is plain words with three marks
// (docs/contracts/openapi.yaml, AssistantMessage.text): a short **label**, `- ` or `1. ` lines, and a line of --- between
// two messages. `links` name what in the text opens something; the first place each name stands becomes the link.
import type { ReactNode } from 'react';
import type { S } from '../api/queries';
import { SEV_COLOR, type Level3 } from './say-level';
import { Link } from '../lib/router';
import { AgentIcon, type AgentIconName } from '../screens/agent/icons';
import { plainText } from './text';
import './say.css';

export type SayLink = S['AssistantLink'];
type Block = { k: 'p'; text: string } | { k: 'ul' | 'ol'; items: string[] };

const BREAK = /\n?^[ \t]*-{3,}[ \t]*$\n?/m;
const BULLET = /^\s*[-•] +(.*)$/;
const NUMBER = /^\s*\d{1,2}[.)] +(.*)$/;

export function blocksOf(message: string): Block[] {
  const out: Block[] = [];
  for (const line of message.split('\n')) {
    const bullet = BULLET.exec(line);
    const number = bullet ? null : NUMBER.exec(line);
    const last = out.at(-1);
    if (bullet || number) {
      const k = bullet ? 'ul' : 'ol';
      const item = (bullet ?? number)![1];
      if (last?.k === k) last.items.push(item);
      else out.push({ k, items: [item] });
    } else if (line.trim()) out.push({ k: 'p', text: line.trim() });
  }
  return out;
}

/** The separate messages. A closing question is one of its own, also when the writer forgot to set it apart. */
export function messagesOf(text: string): string[] {
  const parts = text.split(BREAK).map((t) => t.trim()).filter(Boolean);
  const last = parts.at(-1);
  if (last && parts.length < 3) {
    const blocks = blocksOf(last);
    const end = blocks.at(-1);
    if (blocks.length > 1 && end?.k === 'p' && end.text.endsWith('?')) {
      parts[parts.length - 1] = last.slice(0, last.lastIndexOf(end.text)).trim();
      parts.push(end.text);
    }
  }
  return parts;
}

/** The words alone: to copy, or to read aloud. */
export const wordsOf = (text: string) => plainText(text.split(BREAK).map((t) => t.trim()).filter(Boolean).join('\n\n'));

const ICON: Partial<Record<SayLink['kind'], AgentIconName>> = {
  document: 'documents', task: 'tasks', scenario: 'scenario_report', supplier: 'supplier_report', channel: 'channel', web: 'globe',
};

function Named({ link }: { link: SayLink }) {
  const icon = ICON[link.kind];
  const inside = <>
    {link.kind === 'risk' && link.level ? <i className="say-ring" style={{ borderColor: SEV_COLOR[link.level as Level3] }} /> : icon && <AgentIcon name={icon} size={15} stroke={1.9} />}
    <span>{link.text}</span>
  </>;
  return link.kind === 'web' ? <a className="say-link" href={link.to} target="_blank" rel="noopener noreferrer">{inside}</a>
    : <Link className="say-link" to={link.to}>{inside}</Link>;
}

/** Bold labels, and the links not used yet, in one run of text. */
function inline(text: string, links: SayLink[], used: Set<SayLink>): ReactNode[] {
  const named = (run: string, key: string): ReactNode[] => {
    let at = -1;
    let link: SayLink | undefined;
    for (const l of links) {
      const i = used.has(l) ? -1 : run.indexOf(l.text);
      if (i >= 0 && (at < 0 || i < at)) [at, link] = [i, l];
    }
    if (!link) return run ? [run] : [];
    used.add(link);
    return [...(at ? [run.slice(0, at)] : []), <Named key={`${key}:${link.to}`} link={link} />, ...named(run.slice(at + link.text.length), key)];
  };
  return text.split('**').flatMap<ReactNode>((run, i, all) => {
    const inner = named(run, String(i));
    return i % 2 && i < all.length - 1 ? [<b key={i}>{inner}</b>] : inner;
  });
}

function Message({ text, links, used }: { text: string; links: SayLink[]; used: Set<SayLink> }) {
  return (
    <div className="say">
      {blocksOf(text).map((b, i) => (b.k === 'p' ? <p key={i}>{inline(b.text, links, used)}</p>
        : <b.k key={i}>{b.items.map((t, j) => <li key={j}><span>{inline(t, links, used)}</span></li>)}</b.k>))}
    </div>
  );
}

/** The bubbles, one after the other; the caller lays them out (`.says`). */
export function Said({ text, links = [] }: { text: string; links?: SayLink[] }) {
  const used = new Set<SayLink>();
  return <>{messagesOf(text).map((m, i) => <Message key={i} text={m} links={links} used={used} />)}</>;
}
