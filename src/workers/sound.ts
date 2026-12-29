import type { PomodoroPhase } from '../types/domain';

let sharedContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedContext || sharedContext.state === 'closed') {
    sharedContext = new AudioCtx();
  }
  return sharedContext;
}

/**
 * Must be called inside a user gesture (e.g. clicking "Iniciar") so browsers allow
 * scheduled Web Audio playback later when a Pomodoro phase finishes in the background.
 */
export function unlockAudioContext(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // Ignore autoplay or Web Audio availability restrictions
  }
}

function scheduleChime(ctx: AudioContext, completedPhase: PomodoroPhase): void {
  // Ascending triad for end of focus session; gentler two-tone for end of break
  const notes =
    completedPhase === 'work'
      ? [523.25, 659.25, 783.99] // C5, E5, G5
      : [659.25, 523.25]; // E5, C5

  const baseTime = ctx.currentTime + 0.02;

  notes.forEach((freq, idx) => {
    const start = baseTime + idx * 0.16;
    const duration = 0.42;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + duration + 0.02);
  });
}

/**
 * Synthesizes a clean multi-note chime using Web Audio API (zero external audio files).
 */
export function playPomodoroChime(completedPhase: PomodoroPhase): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          scheduleChime(ctx, completedPhase);
        })
        .catch(() => {
          // Audio playback blocked by browser autoplay policy
        });
      return;
    }

    scheduleChime(ctx, completedPhase);
  } catch {
    // Audio playback can fail silently if user hasn't interacted yet
  }
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export function showPomodoroNotification(completedPhase: PomodoroPhase): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    const title =
      completedPhase === 'work'
        ? 'AprovaLog — Bloco Pomodoro concluído!'
        : 'AprovaLog — Intervalo encerrado!';
    const body =
      completedPhase === 'work'
        ? 'Hora de fazer uma pausa curta ou finalizar sua sessão de estudo.'
        : 'Pronto para iniciar o próximo bloco de foco?';

    new Notification(title, {
      body,
      icon: './pwa-192x192.png',
      tag: 'aprovalog-pomodoro',
    });
  } catch {
    // Ignore notification restrictions in unsupported contexts
  }
}
