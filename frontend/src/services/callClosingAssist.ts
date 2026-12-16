/**
 * Corte asistido por el cliente del cierre ordenado de una llamada de voz
 * (docs/modulos/kiosco-voz-gpt-live.md, "Cierre de la llamada").
 *
 * gpt-live no avisa cuándo terminó de sonar Sofía ni cuándo habla el visitante; el único que lo sabe de verdad es
 * el navegador, que reproduce el audio y tiene el micrófono. Cuando el backend emite `closing`, este módulo mide
 * con Web Audio (RMS) el audio REMOTO y el MICRÓFONO y, cuando Sofía lleva un rato en silencio y el visitante no
 * habla, pide colgar (`/end` con `completed`, el endpoint de siempre). Si el visitante habla, espera; si llega
 * `closing_cancelled`, aborta. Si no hay Web Audio (o el contexto está suspendido) no hace nada: manda el corte de
 * respaldo del backend (8 s).
 *
 * No graba ni guarda audio: solo lee niveles instantáneos.
 */

/** Cada cuánto se miden los niveles. */
export const CLOSING_ASSIST_SAMPLE_MS = 50;
/** Sofía lleva al menos esto en silencio para colgar. */
export const CLOSING_REMOTE_SILENCE_MS = 1_200;
/** El micrófono debe superar el umbral de forma sostenida esto para contar como voz (no un golpe o un auto). */
export const CLOSING_MIC_VOICE_SUSTAIN_MS = 300;
/**
 * Tras la última voz del visitante, silencio del micrófono antes de colgar: da tiempo a que el backend cierre su
 * turno (~0,9 s), lo clasifique y, si sigue la conversación, mande `closing_cancelled`.
 */
export const CLOSING_MIC_QUIET_AFTER_VOICE_MS = 2_500;
/** Ventana de calibración del ruido de fondo del micrófono, desde el inicio de la llamada. */
export const CLOSING_MIC_CALIBRATION_MS = 3_000;
/** Umbral mínimo de voz del micrófono (RMS, 0 a 1) aunque el ruido calibrado sea muy bajo. */
export const CLOSING_MIC_MIN_THRESHOLD = 0.015;
/** La voz debe superar el ruido de fondo calibrado por este factor (~+8 dB). */
export const CLOSING_MIC_NOISE_FACTOR = 2.5;
/** Nivel (RMS) del audio remoto que cuenta como "Sofía está sonando" (el remoto es limpio). */
export const CLOSING_REMOTE_VOICE_THRESHOLD = 0.01;

/** Nivel instantáneo de una fuente de audio (RMS, 0 a 1), o `null` si no se puede medir ahora. */
export interface AudioLevelProbe {
  level: () => number | null;
}

export interface CallClosingAssistOptions {
  remote: AudioLevelProbe;
  microphone: AudioLevelProbe;
  /** Se llama UNA vez cuando corresponde colgar. */
  onHangUp: () => void;
  now?: () => number;
}

interface ClosingState {
  startedAt: number;
  expectFarewell: boolean;
  heardRemote: boolean;
}

/** Ver el comentario del módulo. `start()` al conectar (calibra), `stop()` al terminar. */
export class CallClosingAssist {
  private readonly remote: AudioLevelProbe;
  private readonly microphone: AudioLevelProbe;
  private readonly onHangUp: () => void;
  private readonly now: () => number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private readonly calibration: number[] = [];
  private micThreshold = CLOSING_MIC_MIN_THRESHOLD;
  private calibrated = false;
  private micAboveSince: number | null = null;
  private lastVisitorVoiceAt: number | null = null;
  private lastRemoteVoiceAt: number | null = null;
  private closing: ClosingState | null = null;
  private done = false;

  constructor(options: CallClosingAssistOptions) {
    this.remote = options.remote;
    this.microphone = options.microphone;
    this.onHangUp = options.onHangUp;
    this.now = options.now ?? (() => Date.now());
  }

  /** Empieza a medir (y a calibrar el ruido de fondo del micrófono). Idempotente. */
  start(): void {
    if (this.timer !== null || this.done) return;
    this.startedAt = this.now();
    this.timer = setInterval(() => this.sample(), CLOSING_ASSIST_SAMPLE_MS);
  }

  /** El backend anunció el cierre (`closing`). */
  beginClosing(expectFarewell: boolean): void {
    if (this.done) return;
    this.closing = { startedAt: this.now(), expectFarewell, heardRemote: false };
  }

  /** `closing_cancelled`: no se cuelga. */
  cancelClosing(): void {
    this.closing = null;
  }

  isClosing(): boolean {
    return this.closing !== null;
  }

  /** Deja de medir para siempre (fin de la llamada). */
  stop(): void {
    this.done = true;
    this.closing = null;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private sample(): void {
    const now = this.now();
    this.sampleMicrophone(now);
    const remote = this.remote.level();
    if (remote !== null && remote >= CLOSING_REMOTE_VOICE_THRESHOLD) {
      this.lastRemoteVoiceAt = now;
      if (this.closing) this.closing.heardRemote = true;
    }
    if (this.closing && remote !== null && this.shouldHangUp(now)) {
      this.closing = null;
      this.stop();
      this.onHangUp();
    }
  }

  private sampleMicrophone(now: number): void {
    const level = this.microphone.level();
    if (level === null) {
      // Sin medición del micrófono no se puede saber si el visitante habla: nunca se cuelga por el cliente.
      this.micAboveSince = now;
      this.lastVisitorVoiceAt = now;
      return;
    }
    if (!this.calibrated) {
      if (now - this.startedAt < CLOSING_MIC_CALIBRATION_MS) {
        this.calibration.push(level);
      } else {
        this.finishCalibration();
      }
    }
    if (level >= this.micThreshold) {
      this.micAboveSince ??= now;
      if (now - this.micAboveSince >= CLOSING_MIC_VOICE_SUSTAIN_MS) this.lastVisitorVoiceAt = now;
    } else {
      this.micAboveSince = null;
    }
  }

  private finishCalibration(): void {
    this.calibrated = true;
    if (this.calibration.length === 0) return;
    const sorted = [...this.calibration].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length / 2)] ?? 0;
    this.micThreshold = Math.max(CLOSING_MIC_MIN_THRESHOLD, floor * CLOSING_MIC_NOISE_FACTOR);
    this.calibration.length = 0;
  }

  private shouldHangUp(now: number): boolean {
    const closing = this.closing;
    if (!closing) return false;
    // La despedida de Sofía todavía no sonó: se espera a oírla (si no llega, corta el backend).
    if (closing.expectFarewell && !closing.heardRemote) return false;
    const remoteQuietSince = Math.max(this.lastRemoteVoiceAt ?? closing.startedAt, closing.startedAt);
    if (now - remoteQuietSince < CLOSING_REMOTE_SILENCE_MS) return false;
    // El visitante está hablando (o acaba de hablar): nunca se le corta.
    if (this.micAboveSince !== null) return false;
    if (this.lastVisitorVoiceAt !== null && now - this.lastVisitorVoiceAt < CLOSING_MIC_QUIET_AFTER_VOICE_MS) return false;
    return true;
  }
}

interface AudioContextLike {
  readonly state: string;
  resume: () => Promise<void>;
  close: () => Promise<void>;
  createMediaStreamSource: (stream: MediaStream) => MediaStreamAudioSourceNode;
  createAnalyser: () => AnalyserNode;
}

type AudioContextConstructor = new () => AudioContextLike;

function audioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const candidate: unknown =
    (window as unknown as Record<string, unknown>).AudioContext ??
    (window as unknown as Record<string, unknown>).webkitAudioContext;
  return typeof candidate === 'function' ? (candidate as AudioContextConstructor) : null;
}

function rmsOf(analyser: AnalyserNode, buffer: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (const sample of buffer) sum += sample * sample;
  return Math.sqrt(sum / buffer.length);
}

/** Lo mínimo de la conexión de voz que usa el corte asistido (ver `LiveVoiceConnection`). */
export interface ClosingAssistSource {
  microphone?: MediaStream;
  remoteStream?: () => MediaStream | null;
}

export interface WebAudioProbes {
  remote: AudioLevelProbe;
  microphone: AudioLevelProbe;
  dispose: () => void;
}

/**
 * Medidores RMS con Web Audio del micrófono y del audio remoto (este último se engancha recién cuando llega el
 * track). `null` si el navegador no tiene Web Audio o falla al crearlo: entonces el cliente no asiste el corte.
 */
export function createWebAudioProbes(source: ClosingAssistSource): WebAudioProbes | null {
  const Ctor = audioContextConstructor();
  const microphone = source.microphone;
  const getRemote = source.remoteStream;
  if (Ctor === null || !microphone || !getRemote) return null;
  let context: AudioContextLike;
  let micAnalyser: AnalyserNode;
  try {
    context = new Ctor();
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    micAnalyser = context.createAnalyser();
    micAnalyser.fftSize = 1024;
    context.createMediaStreamSource(microphone).connect(micAnalyser);
  } catch {
    return null;
  }
  const micBuffer = new Float32Array(micAnalyser.fftSize);
  let remoteAnalyser: AnalyserNode | null = null;
  let remoteBuffer: Float32Array<ArrayBuffer> | null = null;
  let disposed = false;
  const running = () => !disposed && context.state === 'running';

  return {
    microphone: { level: () => (running() ? rmsOf(micAnalyser, micBuffer) : null) },
    remote: {
      level: () => {
        if (!running()) return null;
        if (remoteAnalyser === null) {
          const stream = getRemote();
          if (stream === null || stream.getAudioTracks().length === 0) return null;
          try {
            const analyser = context.createAnalyser();
            analyser.fftSize = 1024;
            context.createMediaStreamSource(stream).connect(analyser);
            remoteAnalyser = analyser;
            remoteBuffer = new Float32Array(analyser.fftSize);
          } catch {
            return null;
          }
        }
        return remoteBuffer === null ? null : rmsOf(remoteAnalyser, remoteBuffer);
      },
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      void context.close().catch(() => undefined);
    },
  };
}

/** Un corte asistido listo para la llamada, o `null` si este navegador no puede medir el audio. */
export interface ClosingAssistHandle {
  beginClosing: (expectFarewell: boolean) => void;
  cancelClosing: () => void;
  stop: () => void;
}

/** Arma (y arranca) el corte asistido sobre una conexión de voz. `onHangUp` llama al `/end` de la llamada. */
export function startCallClosingAssist(source: ClosingAssistSource, onHangUp: () => void): ClosingAssistHandle | null {
  const probes = createWebAudioProbes(source);
  if (probes === null) return null;
  const assist = new CallClosingAssist({ remote: probes.remote, microphone: probes.microphone, onHangUp });
  assist.start();
  return {
    beginClosing: (expectFarewell) => assist.beginClosing(expectFarewell),
    cancelClosing: () => assist.cancelClosing(),
    stop: () => {
      assist.stop();
      probes.dispose();
    },
  };
}
