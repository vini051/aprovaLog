import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/db';
import {
  applyPomodoroSessionOverride,
  countDirtyEntities,
  ensureInitialRecords,
  extendActivePomodoroPhase,
  resetActiveTimer,
  saveActiveTimer,
} from '../db/repositories';
import { DEFAULT_ACTIVE_TIMER, DEFAULT_APP_SETTINGS } from '../types/domain';
import {
  POMODORO_EXTEND_STEP_MS,
  POMODORO_MAX_PHASE_TARGET_MS,
  computeExtendedPhaseTarget,
  getPomodoroPhaseTargetMs,
  parseStrictMinutesInput,
  resolvePomodoroMinutes,
} from './pomodoro';

describe('resolvePomodoroMinutes & parseStrictMinutesInput', () => {
  const baseSettings = {
    pomodoro_work_minutes: 50,
    pomodoro_break_minutes: 10,
  };

  it('falls back to app_settings when local overrides are null or undefined', () => {
    const resolvedNull = resolvePomodoroMinutes(
      { custom_work_minutes: null, custom_break_minutes: null },
      baseSettings,
    );
    expect(resolvedNull).toEqual({
      workMinutes: 50,
      breakMinutes: 10,
      defaultWorkMinutes: 50,
      defaultBreakMinutes: 10,
      isOverridden: false,
    });

    const resolvedUndef = resolvePomodoroMinutes({}, baseSettings);
    expect(resolvedUndef.workMinutes).toBe(50);
    expect(resolvedUndef.breakMinutes).toBe(10);
    expect(resolvedUndef.isOverridden).toBe(false);
  });

  it('prefers local session override over app_settings and flags isOverridden', () => {
    const resolved = resolvePomodoroMinutes(
      { custom_work_minutes: 25, custom_break_minutes: 5 },
      baseSettings,
    );
    expect(resolved.workMinutes).toBe(25);
    expect(resolved.breakMinutes).toBe(5);
    expect(resolved.defaultWorkMinutes).toBe(50);
    expect(resolved.defaultBreakMinutes).toBe(10);
    expect(resolved.isOverridden).toBe(true);

    expect(getPomodoroPhaseTargetMs('work', resolved)).toBe(25 * 60 * 1000);
    expect(getPomodoroPhaseTargetMs('break', resolved)).toBe(5 * 60 * 1000);
  });

  it('clamps invalid values (0, negative, > 240, > 60) and falls back cleanly on NaN', () => {
    const zeroAndNeg = resolvePomodoroMinutes(
      { custom_work_minutes: 0, custom_break_minutes: -15 },
      baseSettings,
    );
    expect(zeroAndNeg.workMinutes).toBe(1);
    expect(zeroAndNeg.breakMinutes).toBe(1);
    expect(zeroAndNeg.isOverridden).toBe(true);

    const overflow = resolvePomodoroMinutes(
      { custom_work_minutes: 999, custom_break_minutes: 120 },
      baseSettings,
    );
    expect(overflow.workMinutes).toBe(240);
    expect(overflow.breakMinutes).toBe(60);
    expect(overflow.isOverridden).toBe(true);

    const nanValues = resolvePomodoroMinutes(
      { custom_work_minutes: Number.NaN, custom_break_minutes: Number.POSITIVE_INFINITY },
      baseSettings,
    );
    expect(nanValues.workMinutes).toBe(50);
    expect(nanValues.breakMinutes).toBe(10);
    expect(nanValues.isOverridden).toBe(false);
  });

  it('strictly validates user minute inputs rejecting 0, negatives, decimals, NaN, and out-of-range', () => {
    expect(parseStrictMinutesInput('0', 1, 240)).toBeNull();
    expect(parseStrictMinutesInput('-5', 1, 240)).toBeNull();
    expect(parseStrictMinutesInput('45.5', 1, 240)).toBeNull();
    expect(parseStrictMinutesInput('NaN', 1, 240)).toBeNull();
    expect(parseStrictMinutesInput('', 1, 240)).toBeNull();
    expect(parseStrictMinutesInput('241', 1, 240)).toBeNull();
    expect(parseStrictMinutesInput('61', 1, 60)).toBeNull();

    expect(parseStrictMinutesInput('1', 1, 240)).toBe(1);
    expect(parseStrictMinutesInput('90', 1, 240)).toBe(90);
    expect(parseStrictMinutesInput('240', 1, 240)).toBe(240);
    expect(parseStrictMinutesInput('15', 1, 60)).toBe(15);
  });
});

describe('computeExtendedPhaseTarget (+5 min)', () => {
  it('increments phase_target_ms by +5 min without producing negative remainingMs', () => {
    const fiftyMin = 50 * 60 * 1000;
    const elapsed20Min = 20 * 60 * 1000;

    const extended = computeExtendedPhaseTarget(fiftyMin, elapsed20Min);
    expect(extended.nextPhaseTargetMs).toBe(55 * 60 * 1000);
    expect(extended.remainingMs).toBe(35 * 60 * 1000);
    expect(extended.capped).toBe(false);

    // Even if elapsed already exceeded target + 5m, remainingMs never goes negative
    const overdue = computeExtendedPhaseTarget(fiftyMin, 70 * 60 * 1000);
    expect(overdue.nextPhaseTargetMs).toBe(55 * 60 * 1000);
    expect(overdue.remainingMs).toBe(0);
    expect(overdue.capped).toBe(false);
  });

  it('enforces the 240-minute ceiling when extending', () => {
    const nearCap = 238 * 60 * 1000;
    const clamped = computeExtendedPhaseTarget(nearCap, 10 * 60 * 1000);
    expect(clamped.nextPhaseTargetMs).toBe(POMODORO_MAX_PHASE_TARGET_MS);
    expect(clamped.remainingMs).toBe(230 * 60 * 1000);
    expect(clamped.capped).toBe(false);

    const alreadyAtCap = computeExtendedPhaseTarget(POMODORO_MAX_PHASE_TARGET_MS, 10 * 60 * 1000);
    expect(alreadyAtCap.nextPhaseTargetMs).toBe(POMODORO_MAX_PHASE_TARGET_MS);
    expect(alreadyAtCap.capped).toBe(true);
  });
});

describe('Local-only Pomodoro override persistence (Dexie)', () => {
  beforeEach(async () => {
    await Promise.all([
      db.app_settings.clear(),
      db.active_timer.clear(),
      db.exams.clear(),
      db.subjects.clear(),
      db.topics.clear(),
      db.exam_topics.clear(),
      db.study_sessions.clear(),
      db.study_cycles.clear(),
      db.cycle_items.clear(),
      db.spaced_reviews.clear(),
      db.pending_tombstones.clear(),
    ]);
    await ensureInitialRecords();
  });

  it('applying and clearing local Pomodoro override never mutates app_settings or marks is_dirty', async () => {
    const settingsBefore = await db.app_settings.get('global');
    expect(settingsBefore?.pomodoro_work_minutes).toBe(DEFAULT_APP_SETTINGS.pomodoro_work_minutes);
    expect(settingsBefore?.is_dirty).toBe(false);
    expect(await countDirtyEntities()).toBe(0);

    // Switch timer to pomodoro idle and apply local session override (90/15)
    await saveActiveTimer({
      ...DEFAULT_ACTIVE_TIMER,
      mode: 'pomodoro',
      status: 'idle',
      pomodoro_phase: 'work',
    });

    const updated = await applyPomodoroSessionOverride(90, 15);
    expect(updated.custom_work_minutes).toBe(90);
    expect(updated.custom_break_minutes).toBe(15);
    expect(updated.phase_target_ms).toBe(90 * 60 * 1000);

    // app_settings must remain untouched and clean (0 dirty entities)
    const settingsAfterApply = await db.app_settings.get('global');
    expect(settingsAfterApply).toEqual(settingsBefore);
    expect(settingsAfterApply?.is_dirty).toBe(false);
    expect(await countDirtyEntities()).toBe(0);

    // Clearing override restores default phase_target_ms without dirtying settings
    const cleared = await applyPomodoroSessionOverride(null, null);
    expect(cleared.custom_work_minutes).toBeNull();
    expect(cleared.custom_break_minutes).toBeNull();
    expect(cleared.phase_target_ms).toBe(50 * 60 * 1000);

    const settingsAfterClear = await db.app_settings.get('global');
    expect(settingsAfterClear).toEqual(settingsBefore);
    expect(await countDirtyEntities()).toBe(0);

    // resetActiveTimer also clears custom overrides cleanly
    await applyPomodoroSessionOverride(25, 5);
    const reset = await resetActiveTimer(50);
    expect(reset.custom_work_minutes).toBeNull();
    expect(reset.custom_break_minutes).toBeNull();
    expect(reset.phase_target_ms).toBe(50 * 60 * 1000);
    expect(await countDirtyEntities()).toBe(0);
  });

  it('extends running Pomodoro phase by +5 min without pausing or changing started_at_utc / paused_accumulated_ms', async () => {
    const startedAt = '2026-12-31T15:00:00.000Z';
    const nowMs = Date.parse('2026-12-31T15:10:00.000Z'); // 10 min elapsed

    await saveActiveTimer({
      ...DEFAULT_ACTIVE_TIMER,
      mode: 'pomodoro',
      status: 'running',
      pomodoro_phase: 'work',
      started_at_utc: startedAt,
      paused_accumulated_ms: 5 * 60 * 1000, // 5 min previously accumulated -> 15 min total
      phase_target_ms: 50 * 60 * 1000,
    });

    // Attempting to apply idle override while running must be ignored
    const ignoredOverride = await applyPomodoroSessionOverride(25, 5);
    expect(ignoredOverride.phase_target_ms).toBe(50 * 60 * 1000);

    // Extending +5 min updates phase_target_ms cleanly in place
    const { timer, remainingMs, capped } = await extendActivePomodoroPhase(
      POMODORO_EXTEND_STEP_MS,
      nowMs,
    );
    expect(capped).toBe(false);
    expect(timer.status).toBe('running');
    expect(timer.started_at_utc).toBe(startedAt);
    expect(timer.paused_accumulated_ms).toBe(5 * 60 * 1000);
    expect(timer.phase_target_ms).toBe(55 * 60 * 1000);
    expect(remainingMs).toBe(40 * 60 * 1000);

    // Still zero sync pollution
    expect(await countDirtyEntities()).toBe(0);
  });
});
