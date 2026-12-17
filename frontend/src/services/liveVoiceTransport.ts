/**
 * Transporte WebRTC de la voz del kiosko con OpenAI `gpt-live-1`.
 *
 * El navegador solo hace audio y UI: crea el offer, el BACKEND lo intercambia
 * con OpenAI (la API key nunca llega acá) y devuelve el answer. Las tools, la
 * decisión del residente y el colgado los maneja el backend por el sideband.
 *
 * Contrato (docs/modulos/kiosco-voz-gpt-live.md §3):
 * - data channel `oai-events` creado ANTES del offer; el offer lleva m=audio.
 * - el navegador NO envía `session.start`: espera `session.started`.
 * - el audio del agente llega por el track remoto, no por el data channel.
 */

/** Label del data channel de eventos. */
export const LIVE_VOICE_EVENTS_CHANNEL = 'oai-events';
/** Tope para llegar a `session.started` tras enviar el offer. */
export const LIVE_VOICE_START_TIMEOUT_MS = 20_000;
/**
 * No hay evento de "fin de reproducción": el agente se da por callado si no
 * llegan deltas de su transcripción en este plazo.
 */
export const LIVE_VOICE_SPEECH_IDLE_MS = 1_500;

/** Lo que el kiosko muestra del interlocutor activo. */
export type LiveVoiceActivity = 'listening' | 'speaking' | 'idle';

export type LiveVoiceTranscriptSpeaker = 'visitor' | 'agent';

/** Fragmento de transcripción tal como llegó (sin recortar espacios: se concatena exacto). */
export interface LiveVoiceTranscriptDelta {
  speaker: LiveVoiceTranscriptSpeaker;
  delta: string;
  /** Intervalo del fragmento en la línea de tiempo de la sesión (ms); ausente si el servidor no lo envía. */
  startMs?: number;
  endMs?: number;
}

/** Tope defensivo por fragmento; un delta real son unas pocas palabras. */
export const LIVE_VOICE_MAX_TRANSCRIPT_DELTA_LENGTH = 500;

export interface LiveVoiceNegotiation {
  sdpAnswer: string;
}

export interface LiveVoiceCallbacks {
  /** `session.started` recibido (la voz ya está operativa). */
  onStarted?: () => void;
  /** Quién habla ahora: visitante (`listening`), agente (`speaking`) o nadie (`idle`). */
  onActivity?: (activity: LiveVoiceActivity) => void;
  /**
   * Fragmento de la transcripción del visitante o del agente. Contiene datos
   * personales (RUT, patente): quien lo reciba no debe persistirlo ni loguearlo.
   */
  onTranscriptDelta?: (delta: LiveVoiceTranscriptDelta) => void;
  /** Estado de la conexión WebRTC (`connected`, `disconnected`, `failed`...). */
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  /**
   * Error reportado por el servidor en el data channel (no necesariamente fatal).
   * Solo llega un `code` corto para diagnóstico: el mensaje crudo de OpenAI nunca sale del transporte.
   */
  onError?: (code: string | null) => void;
  /** `session.closed` desde el servidor. */
  onSessionClosed?: () => void;
  /**
   * El navegador rechazó reproducir el audio remoto (política de reproducción automática): hace falta un toque.
   * Opcional; el kiosko fijo no lo usa (su pantalla ya tuvo un toque y la reproducción no se bloquea).
   */
  onAudioPlaybackBlocked?: () => void;
}

export interface LiveVoiceOptions<T extends LiveVoiceNegotiation> {
  /** Micrófono ya autorizado; el transporte lo detiene al cerrar. */
  microphone: MediaStream;
  /** Envía el offer al backend y devuelve su respuesta (con el answer SDP). */
  negotiate: (sdpOffer: string) => Promise<T>;
  callbacks?: LiveVoiceCallbacks;
  startTimeoutMs?: number;
  /** Aborta la conexión en curso (cierra peer y micrófono y rechaza de inmediato). */
  signal?: AbortSignal;
  /**
   * Elemento donde suena el agente. Por defecto se crea uno propio (kiosko fijo). El kiosco virtual pasa un
   * `<audio playsInline>` de la página, activado en el toque de "Continuar": iOS Safari solo deja sonar sin
   * otro gesto a un elemento que el usuario ya activó.
   */
  audio?: HTMLAudioElement;
}

export interface LiveVoiceCloseOptions {
  /** No detiene el micrófono: su dueño lo sigue usando (llamada directa) y lo detiene después. */
  keepMicrophone?: boolean;
}

export interface LiveVoiceConnection<T extends LiveVoiceNegotiation> {
  /** Respuesta del backend a `negotiate`. */
  session: T;
  /**
   * Idempotente: cierra data channel, peer connection, micrófono y audio. Con `keepMicrophone` el micrófono queda
   * vivo para quien lo pidió: el traspaso a la llamada directa con el residente lo reutiliza (`call_ended handoff`).
   */
  close: (options?: LiveVoiceCloseOptions) => void;
  /**
   * Micrófono de la llamada (el mismo que va por WebRTC). Opcional para no romper dobles de prueba: lo usa el
   * corte asistido del cierre (`callClosingAssist`) para saber si el visitante está hablando.
   */
  microphone?: MediaStream;
  /** Audio remoto (Sofía) que se está reproduciendo, o `null` si aún no llegó. Opcional, igual que `microphone`. */
  remoteStream?: () => MediaStream | null;
  /**
   * Deja de enviarle el micrófono a Sofía SIN detenerlo (`replaceTrack(null)` en los emisores): la llamada directa
   * con el residente publica esa MISMA pista, así que `track.enabled = false` la callaría también allá. Se usa al
   * recibir `direct_call ringing`: Sofía ya no debe oír a la visita tras su frase de traspaso. Idempotente; opcional
   * para no romper dobles de prueba.
   */
  muteOutgoing?: () => void;
}

/** Micrófono para un kiosko en exteriores: sin eco, con supresión de ruido y AGC. */
export function requestKioskMicrophone(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const MAX_ERROR_CODE_LENGTH = 64;

/** Solo el `code` (acotado) del error del servidor; nunca su mensaje. */
function extractServerErrorCode(event: Record<string, unknown>): string | null {
  const error = event.error;
  const code = isRecord(error) ? error.code : event.code;
  return typeof code === 'string' && code !== '' ? code.slice(0, MAX_ERROR_CODE_LENGTH) : null;
}

/** El texto del delta, acotado; `null` si falta, no es string o está vacío. */
function extractTranscriptDelta(event: Record<string, unknown>): string | null {
  const delta = event.delta;
  return typeof delta === 'string' && delta !== '' ? delta.slice(0, LIVE_VOICE_MAX_TRANSCRIPT_DELTA_LENGTH) : null;
}

function isValidMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** `start_ms`/`end_ms` del fragmento; null si falta o es inválido (el consumidor usa el orden de llegada). */
function extractTranscriptTiming(event: Record<string, unknown>): { startMs: number; endMs: number } | null {
  if (!isValidMs(event.start_ms)) {
    return null;
  }
  const endMs = isValidMs(event.end_ms) && event.end_ms >= event.start_ms ? event.end_ms : event.start_ms;
  return { startMs: event.start_ms, endMs };
}

/**
 * Abre la voz: peer connection + micrófono + audio remoto + data channel,
 * negocia el SDP y espera `session.started`. Ante cualquier fallo libera todo
 * y rechaza; quien llama sigue siendo dueño del cierre de la sesión backend.
 */
export async function connectLiveVoice<T extends LiveVoiceNegotiation>(
  options: LiveVoiceOptions<T>,
): Promise<LiveVoiceConnection<T>> {
  const { microphone, negotiate, callbacks = {}, startTimeoutMs = LIVE_VOICE_START_TIMEOUT_MS, signal } = options;

  const peer = new RTCPeerConnection();
  const audio = options.audio ?? new Audio();
  audio.autoplay = true;
  let closed = false;
  let started = false;
  let speechIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSpeechIdle = () => {
    if (speechIdleTimer !== null) {
      clearTimeout(speechIdleTimer);
      speechIdleTimer = null;
    }
  };

  const close = (closeOptions: LiveVoiceCloseOptions = {}) => {
    if (closed) {
      return;
    }
    closed = true;
    signal?.removeEventListener('abort', onAbort);
    clearSpeechIdle();
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }
    // Los listeners ya no deben disparar nada tras el cierre.
    peer.onconnectionstatechange = null;
    peer.ontrack = null;
    channel.onmessage = null;
    try {
      channel.close();
    } catch {
      // Ya cerrado.
    }
    if (!closeOptions.keepMicrophone) {
      microphone.getTracks().forEach((track) => track.stop());
    }
    audio.pause();
    audio.srcObject = null;
    try {
      peer.close();
    } catch {
      // Ya cerrado.
    }
  };

  // El data channel se crea ANTES del offer.
  const channel = peer.createDataChannel(LIVE_VOICE_EVENTS_CHANNEL);

  let resolveStarted: () => void = () => undefined;
  let rejectStarted: (error: Error) => void = () => undefined;
  const startedPromise = new Promise<void>((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });
  // Evita "unhandled rejection" si el fallo ocurre antes de que alguien espere la promesa.
  startedPromise.catch(() => undefined);

  function onAbort() {
    rejectStarted(new Error('Conexión de voz cancelada'));
    close();
  }

  const markSpeaking = () => {
    callbacks.onActivity?.('speaking');
    clearSpeechIdle();
    speechIdleTimer = setTimeout(() => {
      speechIdleTimer = null;
      if (!closed) {
        callbacks.onActivity?.('idle');
      }
    }, LIVE_VOICE_SPEECH_IDLE_MS);
  };

  const emitTranscript = (event: Record<string, unknown>, speaker: LiveVoiceTranscriptSpeaker) => {
    const delta = extractTranscriptDelta(event);
    if (delta !== null) {
      const timing = extractTranscriptTiming(event);
      callbacks.onTranscriptDelta?.(timing === null ? { speaker, delta } : { speaker, delta, ...timing });
    }
  };

  channel.onmessage = (message: MessageEvent<unknown>) => {
    if (closed || typeof message.data !== 'string') {
      return;
    }
    let event: unknown;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    if (!isRecord(event) || typeof event.type !== 'string') {
      return;
    }
    switch (event.type) {
      case 'session.started':
        if (!started) {
          started = true;
          resolveStarted();
          callbacks.onStarted?.();
        }
        break;
      case 'session.input_transcript.delta':
        clearSpeechIdle();
        callbacks.onActivity?.('listening');
        emitTranscript(event, 'visitor');
        break;
      case 'session.output_transcript.delta':
        markSpeaking();
        emitTranscript(event, 'agent');
        break;
      case 'session.closed':
        callbacks.onSessionClosed?.();
        break;
      case 'error':
        callbacks.onError?.(extractServerErrorCode(event));
        break;
      default:
        break;
    }
  };

  peer.ontrack = (trackEvent: RTCTrackEvent) => {
    audio.srcObject = trackEvent.streams[0] ?? new MediaStream([trackEvent.track]);
    // Sin gesto previo el navegador puede rechazar play(); el kiosko ya tuvo un toque.
    void audio.play().catch((error: unknown) => {
      // Solo el bloqueo por política; un `AbortError` (otra carga interrumpió esta) no es un bloqueo.
      if (!closed && isRecord(error) && error.name === 'NotAllowedError') {
        callbacks.onAudioPlaybackBlocked?.();
      }
    });
  };

  peer.onconnectionstatechange = () => {
    callbacks.onConnectionStateChange?.(peer.connectionState);
  };

  try {
    if (signal?.aborted) {
      throw new Error('Conexión de voz cancelada');
    }
    signal?.addEventListener('abort', onAbort);
    microphone.getTracks().forEach((track) => peer.addTrack(track, microphone));

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);

    const sdpOffer = peer.localDescription?.sdp ?? offer.sdp;
    if (!sdpOffer) {
      throw new Error('No se pudo generar la oferta de voz');
    }

    const session = await negotiate(sdpOffer);
    if (closed) {
      throw new Error('Conexión de voz cancelada');
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: session.sdpAnswer });

    startTimer = setTimeout(() => {
      rejectStarted(new Error('No se pudo establecer la conexión de voz a tiempo'));
    }, startTimeoutMs);
    await startedPromise;
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }

    const remoteStream = (): MediaStream | null => {
      const source = audio.srcObject;
      return source !== null && 'getAudioTracks' in source ? source : null;
    };
    const muteOutgoing = () => {
      if (closed) {
        return;
      }
      for (const sender of peer.getSenders()) {
        if (sender.track !== null) {
          void sender.replaceTrack(null).catch(() => undefined);
        }
      }
    };
    return { session, close, microphone, remoteStream, muteOutgoing };
  } catch (error) {
    close();
    throw error;
  }
}
