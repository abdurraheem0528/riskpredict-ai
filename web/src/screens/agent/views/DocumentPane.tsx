// A document beside the conversation: its pages, its parts, and what can be done with it. It fills the box it is put in.
import { useState } from 'react';
import { useSession } from '../../../app/Session';
import { DocView } from './DocView';
import './documents.css';

export function DocumentPane({ id }: { id: string }) {
  const { workspace } = useSession();
  const [version, setVersion] = useState<number>();
  return <DocView key={id} ws={workspace.id} id={id} version={version} onVersion={setVersion} />;
}
