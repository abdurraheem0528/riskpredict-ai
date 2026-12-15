import { expect, it } from 'vitest';
import { idleResolution } from '../../src/map/camera';

it('keeps ordinary frames and isolated stalls at native resolution', () => {
  const sample = idleResolution();
  for (const now of [0, 16, 33, 440, 456, 475, 491, 510, 528]) expect(sample(now, 2)).toBe(2);
});

it('reduces sustained idle rendering load and starts each rotation at full quality', () => {
  for (const [ratio, expected] of [[2, 1], [1, 0.65], [0.5, 0.5]]) {
    const sample = idleResolution();
    for (let i = 0; i < 5; i++) expect(sample(i * 200, ratio)).toBe(ratio);
    expect(sample(1000, ratio)).toBe(expected);
    expect(idleResolution()(1200, ratio)).toBe(ratio);
  }
});
