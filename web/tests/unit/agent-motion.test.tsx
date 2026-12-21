import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useRef } from 'react';
import { BubbleGroup, bubbleGap, RequestIndicator, StreamingBubble, TypingPill } from '../../src/screens/agent/ChatMotion';
import { useChatMotion } from '../../src/screens/agent/useChatMotion';

function preference(reduced: boolean) {
  const media = { matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => media });
}
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const parts = ['One', 'Two', 'Three'].map(text => ({ text, node: <div className="ag-bubble" key={text}>{text}</div> }));

function Thread({ live = true, size = 3, session = false }) {
  const ref = useRef<HTMLDivElement>(null);
  const motion = useChatMotion(ref, null, session ? 'archived' : null, null);
  return <div role="log" ref={ref} onScroll={motion.onScroll}>
    <BubbleGroup live={live} onArrival={motion.onArrival} parts={parts.slice(0, size)} />
  </div>;
}

describe('Agent motion', () => {
  const previous = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  beforeEach(() => {
    vi.useFakeTimers();
    preference(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    if (previous) Object.defineProperty(window, 'matchMedia', previous);
    else Reflect.deleteProperty(window, 'matchMedia');
    if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });

  it('animates a single arrival exactly once with no extra typing indicator', () => {
    const ui = render(<Thread size={1} />);
    expect(screen.getByText('One')).toHaveClass('ag-enter');
    expect(screen.queryByRole('status')).toBeNull();
    screen.getByText('One').classList.remove('ag-enter');
    ui.rerender(<Thread size={1} />);
    expect(screen.getByText('One')).not.toHaveClass('ag-enter');
  });

  it('staggers simultaneous arrivals and resets the sequence after 400 ms', () => {
    const scroll = { current: document.createElement('div') };
    const { result } = renderHook(() => useChatMotion(scroll, null, null, null));
    const arrivals = Array.from({ length: 4 }, () => document.createElement('div'));
    result.current.onArrival(arrivals.slice(0, 2));
    tick(399);
    result.current.onArrival([arrivals[2]]);
    tick(400);
    result.current.onArrival([arrivals[3]]);
    expect(arrivals.map(el => el.style.getPropertyValue('--ag-delay'))).toEqual(['0ms', '70ms', '140ms', '0ms']);
  });

  it('measures the composer before it clears and keeps the flight until the longer animation ends', () => {
    const scroll = { current: document.createElement('div') };
    const { result, rerender } = renderHook((pending: string | null) => useChatMotion(scroll, pending, null, null),
      { initialProps: null as string | null });
    const form = document.createElement('form');
    const input = document.createElement('textarea');
    form.append(input);
    form.getBoundingClientRect = () => new DOMRect(20, 640, 600, 40);
    input.getBoundingClientRect = () => new DOMRect(54, 644, 480, 32);
    result.current.prepareSend(input);
    const row = document.createElement('div');
    const bubble = document.createElement('div');
    row.append(bubble);
    bubble.getBoundingClientRect = () => new DOMRect(380, 520, 240, 40);
    result.current.outgoing.current = bubble;
    rerender('Question');
    expect(row.style.getPropertyValue('--ag-x')).toBe('-326px');
    expect(row.style.getPropertyValue('--ag-y')).toBe('120px');
    const end = (animationName: string) => fireEvent(bubble, Object.assign(new Event('animationend'), { animationName }));
    end('ag-fade');
    expect(row).toHaveClass('ag-flying');
    end('ag-fly');
    expect(row).not.toHaveClass('ag-flying');
  });

  it('paces three bubbles by the length of the next one and returns to dots in between', () => {
    expect(bubbleGap('  ')).toBe(800);
    expect(bubbleGap(' '.padEnd(100, 'a'))).toBe(1600);
    render(<Thread />);
    expect(screen.getByText('One')).toBeVisible();
    expect(screen.getByRole('status')).toHaveAccessibleName('Thinking');
    tick(841);
    expect(screen.queryByText('Two')).toBeNull();
    tick(1);
    expect(screen.getByText('Two')).toHaveClass('ag-enter');
    expect(screen.getByRole('status')).toBeVisible();
    tick(869);
    expect(screen.queryByText('Three')).toBeNull();
    tick(1);
    expect(screen.getByText('Three')).toHaveClass('ag-enter');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('flushes interrupted replies and never animates re-opened history', () => {
    const ui = render(<Thread />);
    ui.rerender(<Thread live={false} />);
    expect(screen.getByText('Three')).not.toHaveClass('ag-enter');
    expect(screen.queryByRole('status')).toBeNull();
    ui.unmount();
    const saved = render(<Thread session live={false} />);
    expect(saved.container.querySelectorAll('.ag-enter')).toHaveLength(0);
    expect(screen.getByText('Three')).toBeVisible();
  });

  it.each([120, 121])('respects reading position %i px from the bottom when a reply arrives', distance => {
    render(<Thread />);
    const log = screen.getByRole('log');
    const scrollTo = vi.fn();
    Object.defineProperties(log, {
      scrollHeight: { value: 1000, configurable: true }, clientHeight: { value: 400 },
      scrollTop: { value: 600 - distance, writable: true }, scrollTo: { value: scrollTo },
    });
    tick(20);
    scrollTo.mockClear();
    fireEvent.scroll(log);
    Object.defineProperty(log, 'scrollHeight', { value: 1200 });
    tick(860);
    tick(20); // The committed bubble schedules scrolling on the following frame.
    if (distance === 120) expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' });
    else expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps one pill and crossfades its content with the supplied timing', () => {
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ cancel }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    const ui = render(<RequestIndicator />);
    const pill = screen.getByRole('status');
    tick(320);
    expect(screen.getByRole('status')).toBe(pill);
    expect(pill).toHaveAccessibleName('Asking RiskPredict');
    expect(animate).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({ duration: 340 }));
    expect(animate).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({ duration: 200 }));
    expect(animate).toHaveBeenNthCalledWith(3, expect.anything(), expect.objectContaining({ duration: 240, delay: 110 }));
    tick(1399);
    expect(pill).toHaveClass('ag-labeled');
    tick(1);
    expect(pill).toHaveAccessibleName('Thinking');
    expect(animate).toHaveBeenCalledTimes(6);
    ui.unmount();
    expect(cancel).toHaveBeenCalledTimes(6);
  });

  it('skips entry, pacing, smooth scroll and pill morphs under reduced motion', () => {
    preference(true);
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    const ui = render(<Thread />);
    const log = screen.getByRole('log');
    Object.defineProperty(log, 'scrollHeight', { value: 900 });
    tick(20);
    expect(log.scrollTop).toBe(900);
    expect(screen.getByText('Three')).toBeVisible();
    expect(log.querySelector('.ag-enter')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    ui.rerender(<TypingPill />);
    ui.rerender(<TypingPill label="Waiting" />);
    expect(animate).not.toHaveBeenCalled();
  });

  it('uses one bubble and a reserved caret for incremental text, then drops the caret on completion', () => {
    const onUpdate = vi.fn();
    const ui = render(<StreamingBubble text="" onUpdate={onUpdate} />);
    expect(screen.getByRole('status')).toBeVisible();
    ui.rerender(<StreamingBubble text="First" onUpdate={onUpdate} />);
    tick(20);
    expect(screen.queryByRole('status')).toBeNull();
    const bubble = screen.getByText('First');
    expect(bubble.querySelector('.ag-caret')).toBeInTheDocument();
    ui.rerender(<StreamingBubble text="First reply" onUpdate={onUpdate} />);
    tick(20);
    expect(screen.getByText('First reply')).toBe(bubble);
    ui.rerender(<StreamingBubble text="First reply." complete onUpdate={onUpdate} />);
    expect(screen.getByText('First reply.')).toBe(bubble);
    expect(ui.container.querySelector('.ag-caret')).toBeNull();
  });
});
