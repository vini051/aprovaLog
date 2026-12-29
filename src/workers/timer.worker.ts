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

function emitTick(): void {
  const elapsedMs = pausedAccumulatedMs + Math.max(0, Date.now() - startedAtMs);
  const remainingMs =
    currentMode === 'pomodoro' ? Math.max(0, phaseTargetMs - elapsedMs) : null;

  workerScope.postMessage({
    type: 'TICK',
    elapsedMs,
    remainingMs,
  });

  if (
    currentMode === 'pomodoro' &&
    phaseTargetMs > 0 &&
    elapsedMs >= phaseTargetMs &&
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

  if (msg.type === 'START') {
    clearTimerLoop();
    currentMode = msg.mode;
    currentPhase = msg.pomodoroPhase;
    startedAtMs = msg.startedAtMs;
    pausedAccumulatedMs = msg.pausedAccumulatedMs;
    phaseTargetMs = msg.phaseTargetMs;
    phaseCompletedEmitted = false;

    emitTick();
    intervalId = setInterval(emitTick, 250);
  }
};
