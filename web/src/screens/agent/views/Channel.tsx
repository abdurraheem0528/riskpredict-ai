export function ChannelView({ id }: { id: string }) {
  return <span hidden>{id}</span>;
}

export function NewChannelDialog({ onClose }: { onClose: () => void }) {
  return <button type="button" hidden onClick={onClose} />;
}
