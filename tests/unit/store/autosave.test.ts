import { expect, it, vi } from 'vitest';
import { createInitialProject } from '../../../src/store/constants.ts';

it('keeps a legacy image recoverable when there is no room for a second copy', async () => {
  const image = 'data:image/png;base64,' + 'a'.repeat(20_000);
  const project = { ...createInitialProject(), imageDataUrl: image };
  const legacy = JSON.stringify({ project });
  const entries = new Map([['pd_autosave_v1', legacy]]);
  const localStorage = {
    getItem: (key: string) => entries.get(key) ?? null,
    removeItem: (key: string) => entries.delete(key),
    setItem(key: string, value: string) {
      const used = [...entries].reduce((n, [k, v]) => n + (k === key ? 0 : v.length), 0);
      if (used + value.length > legacy.length + 500) throw new Error('QuotaExceededError');
      entries.set(key, value);
    },
  };
  vi.useFakeTimers();
  vi.stubGlobal('window', { localStorage, setTimeout, clearTimeout, addEventListener: vi.fn() });
  try {
    const { useStudioStore } = await import('../../../src/store/studioStore.ts');
    for (const title of ['First edit', 'Next edit']) {
      useStudioStore.setState({ project: { ...project, title } });
      vi.advanceTimersByTime(1000);
      const saved = JSON.parse(entries.get('pd_autosave_v1')!);
      expect(saved.project.title).toBe(title);
      expect(saved.omittedLargeImage).not.toBe(true);
      expect(saved.project.imageDataUrl ?? entries.get('pd_autosave_img_v1')).toBe(image);
    }
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
