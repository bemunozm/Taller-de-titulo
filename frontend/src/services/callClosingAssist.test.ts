import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CallClosingAssist,
  CLOSING_ASSIST_SAMPLE_MS,
  CLOSING_MIC_CALIBRATION_MS,
  CLOSING_MIC_QUIET_AFTER_VOICE_MS,
  CLOSING_REMOTE_SILENCE_MS,
  createWebAudioProbes,
  startCallClosingAssist,
} from './callClosingAssist';

/** Analizador falso: el nivel lo fija la prueba. */
function probe(initial: number | null = 0) {
  let value: number | null = initial;
  return {
    level: () => value,
    set: (next: number | null) => {
      value = next;
    },
  };
}

const QUIET = 0.002;
const VOICE = 0.2;

describe('CallClosingAssist (corte asistido del cierre)', () => {
  let remote: ReturnType<typeof probe>;
  let mic: ReturnType<typeof probe>;
  let onHangUp: ReturnType<typeof vi.fn<() => void>>;
  let assist: CallClosingAssist;

  beforeEach(() => {
    vi.useFakeTimers();
    remote = probe(QUIET);
    mic = probe(QUIET);
    onHangUp = vi.fn<() => void>();
    assist = new CallClosingAssist({ remote, microphone: mic, onHangUp });
    assist.start();
    // Calibración del ruido de fondo (calle silenciosa).
    vi.advanceTimersByTime(CLOSING_MIC_CALIBRATION_MS + CLOSING_ASSIST_SAMPLE_MS);
  });

  afterEach(() => {
    assist.stop();
    vi.useRealTimers();
  });

  it('sin closing nunca cuelga, aunque haya silencio', () => {
    vi.advanceTimersByTime(60_000);
    expect(onHangUp).not.toHaveBeenCalled();
  });

  it('cuelga tras oír la despedida y 1,2 s de silencio remoto, con el micrófono en silencio', () => {
    assist.beginClosing(true);
    // Aún no suena la despedida: no cuelga por mucho silencio que haya.
    vi.advanceTimersByTime(5_000);
    expect(onHangUp).not.toHaveBeenCalled();
    remote.set(VOICE);
    vi.advanceTimersByTime(1_500);
    remote.set(QUIET);
    vi.advanceTimersByTime(CLOSING_REMOTE_SILENCE_MS - CLOSING_ASSIST_SAMPLE_MS);
    expect(onHangUp).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CLOSING_ASSIST_SAMPLE_MS * 2);
    expect(onHangUp).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(onHangUp).toHaveBeenCalledTimes(1);
  });

  it('sin despedida pendiente (Sofía ya hablaba): cuelga en cuanto ella calla 1,2 s', () => {
    remote.set(VOICE);
    assist.beginClosing(false);
    vi.advanceTimersByTime(2_000);
    expect(onHangUp).not.toHaveBeenCalled();
    remote.set(QUIET);
    vi.advanceTimersByTime(CLOSING_REMOTE_SILENCE_MS + CLOSING_ASSIST_SAMPLE_MS);
    expect(onHangUp).toHaveBeenCalledTimes(1);
  });

  it('no cuelga con voz local sostenida; espera a que el visitante calle un rato', () => {
    assist.beginClosing(false);
    mic.set(VOICE);
    vi.advanceTimersByTime(4_000);
    expect(onHangUp).not.toHaveBeenCalled();
    mic.set(QUIET);
    vi.advanceTimersByTime(CLOSING_MIC_QUIET_AFTER_VOICE_MS - 200);
    expect(onHangUp).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(onHangUp).toHaveBeenCalledTimes(1);
  });

  it('un golpe corto en el micrófono (< 300 ms) no cuenta como voz', () => {
    assist.beginClosing(false);
    mic.set(VOICE);
    vi.advanceTimersByTime(150);
    mic.set(QUIET);
    vi.advanceTimersByTime(CLOSING_REMOTE_SILENCE_MS);
    expect(onHangUp).toHaveBeenCalledTimes(1);
  });

  it('calibra contra el ruido de fondo: una calle ruidosa no se toma como voz', () => {
    assist.stop();
    const noisyMic = probe(0.05);
    const quietRemote = probe(QUIET);
    const hangUp = vi.fn<() => void>();
    const noisy = new CallClosingAssist({ remote: quietRemote, microphone: noisyMic, onHangUp: hangUp });
    noisy.start();
    vi.advanceTimersByTime(CLOSING_MIC_CALIBRATION_MS + CLOSING_ASSIST_SAMPLE_MS);
    noisy.beginClosing(false);
    vi.advanceTimersByTime(CLOSING_MIC_QUIET_AFTER_VOICE_MS + CLOSING_REMOTE_SILENCE_MS);
    expect(hangUp).toHaveBeenCalledTimes(1);
    noisy.stop();
  });

  it('aborta con closing_cancelled', () => {
    assist.beginClosing(false);
    vi.advanceTimersByTime(500);
    assist.cancelClosing();
    vi.advanceTimersByTime(30_000);
    expect(onHangUp).not.toHaveBeenCalled();
  });

  it('sin medición (contexto suspendido o sin audio remoto) no hace nada', () => {
    remote.set(null);
    assist.beginClosing(false);
    vi.advanceTimersByTime(30_000);
    expect(onHangUp).not.toHaveBeenCalled();
    remote.set(QUIET);
    mic.set(null);
    vi.advanceTimersByTime(30_000);
    expect(onHangUp).not.toHaveBeenCalled();
  });

  it('stop() detiene la medición: nada dispara después', () => {
    assist.beginClosing(false);
    assist.stop();
    vi.advanceTimersByTime(30_000);
    expect(onHangUp).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('sin Web Audio', () => {
  it('createWebAudioProbes y startCallClosingAssist devuelven null (manda el corte del servidor)', () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    const source = { microphone: {} as MediaStream, remoteStream: () => null };
    expect(createWebAudioProbes(source)).toBeNull();
    expect(startCallClosingAssist(source, () => undefined)).toBeNull();
    vi.unstubAllGlobals();
  });

  it('sin micrófono o sin audio remoto en la conexión tampoco asiste', () => {
    expect(createWebAudioProbes({})).toBeNull();
  });

  it('si crear el AudioContext falla, devuelve null sin lanzar', () => {
    vi.stubGlobal(
      'AudioContext',
      vi.fn(() => {
        throw new Error('no audio');
      }),
    );
    expect(createWebAudioProbes({ microphone: {} as MediaStream, remoteStream: () => null })).toBeNull();
    vi.unstubAllGlobals();
  });
});
