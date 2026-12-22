import type { UseQueryResult } from '@tanstack/react-query';
import type { ChatDetail } from '../../assistant/api';
import type { Conversations } from './conversations';

export function Chat({ id }: { talk: Conversations; id: string | null; thread: UseQueryResult<ChatDetail> }) {
  return <span hidden>{id}</span>;
}
