import { describe, expect, it, vi } from 'vitest';
import type { TimerStatus } from '../types/domain';

vi.mock('virtual:pwa-register', () => ({
  registerSW: vi.fn(() => vi.fn(async () => {})),
}));

import { createSwUpdateGuard } from './pwaUpdater';

describe('PWA Service Worker update guard', () => {
  it('defers reload while active_timer.status === "running" and applies once paused or idle', async () => {
    let status: TimerStatus = 'running';
    const applyUpdate = vi.fn(async () => {});
    const guard = createSwUpdateGuard(async () => status);

    const appliedImmediately = await guard.onNeedRefresh(applyUpdate);
    expect(appliedImmediately).toBe(false);
    expect(applyUpdate).not.toHaveBeenCalled();
    expect(guard.hasPendingUpdate()).toBe(true);

    // Staying in running must NOT flush
    expect(await guard.onTimerStatusChange('running')).toBe(false);
    expect(applyUpdate).not.toHaveBeenCalled();

    // Pausing/stopping the timer flushes the queued update exactly once
    status = 'paused';
    expect(await guard.onTimerStatusChange('paused')).toBe(true);
    expect(applyUpdate).toHaveBeenCalledTimes(1);
    expect(guard.hasPendingUpdate()).toBe(false);

    // Further transitions must not re-apply
    expect(await guard.onTimerStatusChange('idle')).toBe(false);
    expect(applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('applies Service Worker update immediately when timer is idle or paused', async () => {
    const applyUpdate = vi.fn(async () => {});
    const guard = createSwUpdateGuard(async () => 'idle');

    const applied = await guard.onNeedRefresh(applyUpdate);
    expect(applied).toBe(true);
    expect(applyUpdate).toHaveBeenCalledTimes(1);
    expect(guard.hasPendingUpdate()).toBe(false);
  });
});
