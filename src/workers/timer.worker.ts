import type { PomodoroPhase, TimerMode } from '../types/domain';

export type TimerWorkerCommand =
  | {
      type: 'START';
      mode: TimerMode;
      pomodoroPhase: PomodoroPhase;
      startedAtMs: number;
      pausedAccumulatedMs: number;
      phaseTargetMs: number;
    }
  | {
      type: 'UPDATE_TARGET';
      phaseTargetMs: number;
    }
  | {
      type: 'STOP';
    };

export type TimerWorkerEvent =
  | {
      type: 'TICK';
      elapsedMs: number;
      remainingMs: number | null;
    }
  | {
      type: 'PHASE_COMPLETE';
      pomodoroPhase: PomodoroPhase;
      elapsedMs: number;
    };

interface WorkerGlobalScopeLike {
  onmessage: ((ev: MessageEvent<TimerWorkerCommand>) => void) | null;
  postMessage: (message: TimerWorkerEvent) => void;
}

const workerScope = globalThis as unknown as WorkerGlobalScopeLike;

let intervalId: ReturnType<typeof setInterval> | null = null;
let phaseCompletedEmitted = false;
let currentMode: TimerMode = 'free';
let currentPhase: PomodoroPhase = 'work';
let startedAtMs = 0;
let pausedAccumulatedMs = 0;
let phaseTargetMs = 0;

function clearTimerLoop(): void {
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

function sanitizeMs(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function emitTick(): void {
  const safeStart = Number.isFinite(startedAtMs) ? startedAtMs : Date.now();
  const elapsedMs = sanitizeMs(pausedAccumulatedMs) + Math.max(0, Date.now() - safeStart);
  const safeTarget = sanitizeMs(phaseTargetMs);
  const remainingMs =
    currentMode === 'pomodoro' ? Math.max(0, safeTarget - elapsedMs) : null;

  workerScope.postMessage({
    type: 'TICK',
    elapsedMs,
    remainingMs,
  });

  if (
    currentMode === 'pomodoro' &&
    safeTarget > 0 &&
    elapsedMs >= safeTarget &&
    !phaseCompletedEmitted
  ) {
    phaseCompletedEmitted = true;
    workerScope.postMessage({
      type: 'PHASE_COMPLETE',
      pomodoroPhase: currentPhase,
      elapsedMs,
    });
  }
}

workerScope.onmessage = (event: MessageEvent<TimerWorkerCommand>) => {
  const msg = event.data;

  if (msg.type === 'STOP') {
    clearTimerLoop();
    phaseCompletedEmitted = false;
    return;
  }

  if (msg.type === 'UPDATE_TARGET') {
    phaseTargetMs = sanitizeMs(msg.phaseTargetMs);
    const safeStart = Number.isFinite(startedAtMs) ? startedAtMs : Date.now();
    const elapsedMs = sanitizeMs(pausedAccumulatedMs) + Math.max(0, Date.now() - safeStart);
    if (elapsedMs < phaseTargetMs) {
      phaseCompletedEmitted = false;
    }
    if (intervalId !== null) {
      emitTick();
    }
    return;
  }

  if (msg.type === 'START') {
    clearTimerLoop();
    currentMode = msg.mode;
    currentPhase = msg.pomodoroPhase;
    startedAtMs = Number.isFinite(msg.startedAtMs) ? msg.startedAtMs : Date.now();
    pausedAccumulatedMs = sanitizeMs(msg.pausedAccumulatedMs);
    phaseTargetMs = sanitizeMs(msg.phaseTargetMs);
    phaseCompletedEmitted = false;

    emitTick();
    intervalId = setInterval(emitTick, 250);
  }
};
