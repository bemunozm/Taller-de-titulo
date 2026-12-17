import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { isAxiosError } from 'axios';
import {
  CONCIERGE_VOICE_EVENT,
  ConciergeAPI,
  parseConciergeVoiceEvent,
  type ConciergeVoiceEvent,
  type KioskQrAccess,
  type StartVoiceSessionResponse,
  type ToolExecutionResponse,
  type VoiceCallEndReason,
} from '@/api/ConciergeAPI';
import { kioskSocket } from '@/services/KioskSocketService';
import { kioskEndSessionQueue, type KioskFinalStatus } from '@/services/kioskEndSessionQueue';
import { startCallClosingAssist, type ClosingAssistHandle } from '@/services/callClosingAssist';
import {
  connectLiveVoice,
  requestKioskMicrophone,
  type LiveVoiceActivity,
  type LiveVoiceTranscriptDelta,
  type LiveVoiceConnection,
} from '@/services/liveVoiceTransport';
import type { KioskCredential } from '@/services/kioskCredentialStore';
import { useKioskCredential } from '@/hooks/useKioskCredential';
import { useKioskConnectivity } from '@/hooks/kiosk/useKioskConnectivity';
import { useIdleTimeout } from '@/hooks/kiosk/useIdleTimeout';
import { useKioskDocumentMode } from '@/hooks/kiosk/useKioskDocumentMode';
import { useKioskPwa } from '@/hooks/kiosk/useKioskPwa';
import { useWakeLock } from '@/hooks/kiosk/useWakeLock';
import {
  buildResidentOutcomeMessages,
  interpretKioskSessionStatus,
  interpretResidentResponsePayload,
  readResidentResponseAccess,
  type KioskWaitOutcome,
} from '@/helpers/kioskResidentResponse';
import type { DirectCallVisitorEvent } from '@/helpers/directCall';
import { VisitorDirectCall, type VisitorDirectCallState } from '@/services/visitorDirectCall';
import { KioskDirectCallStatus } from '@/components/concierge/KioskDirectCallStatus';
import { RATE_LIMIT_MESSAGE, getUserFacingErrorMessage } from '@/helpers/httpErrors';
import { describeNotifiedResidents, maskHubId } from '@/helpers/kiosk';
import {
  KIOSK_CALL_ENDED_IDLE_MS,
  KIOSK_CALL_MAX_MARGIN_MS,
  KIOSK_CALL_OFFLINE_GRACE_MS,
  KIOSK_CONNECTION_LOST_NOTICE_MS,
  KIOSK_IDLE_RESET_MS,
  KIOSK_SESSION_CLOSED_GRACE_MS,
  KIOSK_TRANSPORT_ERROR_GRACE_MS,
  KIOSK_VOICE_CONNECT_TIMEOUT_MS,
  KIOSK_WATCHDOG_MS,
} from '@/helpers/kioskTimings';
import { appendTranscriptDelta, type SpeechTurn } from '@/helpers/transcriptTurns';
import { useLongPress } from '@/hooks/useLongPress';
import { KioskPrivacyNotice } from '@/components/concierge/KioskPrivacyNotice';
import { PrivacyPolicyDialog } from '@/components/privacy/PrivacyPolicyDialog';
import { KioskPairingScreen } from '@/components/concierge/KioskPairingScreen';
import { KioskUnpairPanel } from '@/components/concierge/KioskUnpairPanel';
import { ConversationStatus, type ConversationState } from '@/components/concierge/ConversationStatus';
import { CollectedDataPanel, type CollectedData } from '@/components/concierge/CollectedDataPanel';
import { AudioVisualizer } from '@/components/concierge/AudioVisualizer';
import { TranscriptDisplay, type TranscriptMessage } from '@/components/concierge/TranscriptDisplay';
import { DialPad } from '@/components/concierge/DialPad';
import { CallTopBar } from '@/components/concierge/CallTopBar';
import { KioskErrorBoundary } from '@/components/concierge/KioskErrorBoundary';
import { KioskHomePaths, type KioskHomePath } from '@/components/concierge/KioskHomePaths';
import { KioskNotice } from '@/components/concierge/KioskNotice';
import { KioskOfflineOverlay } from '@/components/concierge/KioskOfflineOverlay';
import { KioskQrMode } from '@/components/concierge/KioskQrMode';
import { KioskScreensaver, KIOSK_SCREENSAVER_AFTER_MS } from '@/components/concierge/KioskScreensaver';
import { ExclamationCircleIcon } from '@heroicons/react/24/outline';
import { Subheading } from '@/components/ui/Heading';
import { Text } from '@/components/ui/Text';
import { Button } from '@/components/ui/Button';

/** Gesto de operador sobre el identificador del dispositivo para desemparejar. */
const UNPAIR_LONG_PRESS_MS = 3_000;
/** Tras la llamada directa sin decisión, `/status` se consulta con esta cadencia (el socket es lo principal). */
export const KIOSK_DIRECT_CALL_STATUS_POLL_MS = 3_000;
/** `call_ended handoff` sin su `direct_call ringing`: pasado esto se cierra como una llamada terminada. */
export const KIOSK_HANDOFF_WITHOUT_RINGING_MS = 5_000;

const VOICE_BUSY_MESSAGE = 'Este kiosko ya tiene una llamada en curso. Espera un momento e intenta de nuevo.';
const VOICE_TRANSPORT_ERROR_MESSAGE = 'Hubo un problema con la conexión de voz.';
const VOICE_UNAVAILABLE_MESSAGE =
  'El servicio de voz no está disponible en este momento. Si necesita ingresar, use el citófono.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function clearTimer(timerRef: RefObject<ReturnType<typeof setTimeout> | null>): void {
  if (timerRef.current !== null) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
}

/** Mensaje amable para un fallo al abrir la voz (409, 429, 502/503 u otro). */
function describeVoiceStartError(err: unknown): string {
  if (isAxiosError(err)) {
    const status = err.response?.status;
    if (status === 409) {
      return VOICE_BUSY_MESSAGE;
    }
    if (status === 429) {
      return RATE_LIMIT_MESSAGE;
    }
    if (status === 502 || status === 503) {
      return VOICE_UNAVAILABLE_MESSAGE;
    }
  }
  return getUserFacingErrorMessage(err, 'Error al conectar con el conserje digital');
}

/**
 * Kiosko del Conserje Digital (`/digital-concierge`, vista pública).
 *
 * El kiosko es un DEVICE `web-kiosk` del condominio, no un usuario humano.
 * Sin credencial emparejada muestra la pantalla de emparejamiento; un 401 del
 * backend la borra y vuelve a esa pantalla (ver `ConciergeAPI`).
 */
export function DigitalConciergeView() {
  return (
    <KioskErrorBoundary>
      <KioskShell />
    </KioskErrorBoundary>
  );
}

/**
 * Modo kiosko del documento (tema oscuro forzado, sin zoom ni selección),
 * PWA mínima y pantalla siempre encendida: aplican igual con o sin
 * credencial, así que viven fuera de `KioskConcierge`.
 */
function KioskShell() {
  useKioskDocumentMode();
  useKioskPwa();
  useWakeLock();
  const credential = useKioskCredential();

  if (!credential) {
    return <KioskPairingScreen />;
  }

  return <KioskConcierge key={credential.hubId} credential={credential} />;
}

interface KioskConciergeProps {
  credential: KioskCredential;
}

function KioskConcierge({ credential }: KioskConciergeProps) {
  // Estado de la sesión
  const [conversationState, setConversationState] = useState<ConversationState>('idle');
  const [isConnected, setIsConnected] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [targetHouse, setTargetHouse] = useState<string | null>(null); // Casa marcada desde el DialPad
  // La llamada terminó (el backend colgó): el resultado queda a la vista unos segundos.
  const [callEnded, setCallEnded] = useState(false);
  // El backend anunció el cierre ordenado (`closing`): aviso discreto hasta que termine o se cancele.
  const [isClosingSoon, setIsClosingSoon] = useState(false);
  const [isUnpairOpen, setIsUnpairOpen] = useState(false);
  // Casa marcada que espera el "Continuar" del aviso de privacidad (antes del micrófono).
  const [consentHouse, setConsentHouse] = useState<string | null>(null);
  // Política abierta desde el enlace del teclado.
  const [isPolicyOpen, setIsPolicyOpen] = useState(false);
  const unpairGesture = useLongPress(() => setIsUnpairOpen(true), UNPAIR_LONG_PRESS_MS);
  // Camino del inicio y reinicio del teclado (sus dígitos viven dentro de `DialPad`: otra `key` lo vacía).
  const [homePath, setHomePath] = useState<KioskHomePath>('dial');
  const [dialResetKey, setDialResetKey] = useState(0);
  // Aviso a pantalla completa (hoy solo el corte de conexión); vuelve solo al inicio.
  const [notice, setNotice] = useState<'connection-lost' | null>(null);
  const [isScreensaverOn, setIsScreensaverOn] = useState(false);
  // Llamada directa con el residente (Sofía ya no está en la llamada).
  const [directCall, setDirectCall] = useState<VisitorDirectCallState | null>(null);
  const { status: connectivityStatus } = useKioskConnectivity();
  // Inicio: sin llamada ni casa marcada (teclado o lector de QR).
  const isIdleAtDialPad = !isConnected && !targetHouse;

  // Datos recolectados y avisos del sistema (la voz ya no entrega transcripción al kiosko)
  const [collectedData, setCollectedData] = useState<CollectedData>({});
  const [systemNotices, setSystemNotices] = useState<TranscriptMessage[]>([]);
  // Habla del visitante y de Sofía agrupada en turnos. Solo en memoria: puede traer RUT,
  // no se persiste ni se loguea y se borra al terminar la llamada y al volver al inicio.
  const [speechTurns, setSpeechTurns] = useState<SpeechTurn[]>([]);

  // Referencias (valores que leen los closures de la voz, del socket y de los timers)
  const mountedRef = useRef(true);
  const voiceRef = useRef<LiveVoiceConnection<StartVoiceSessionResponse> | null>(null);
  // Corte asistido del cierre (mide el audio real); null si el navegador no tiene Web Audio.
  const closingAssistRef = useRef<ClosingAssistHandle | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  // El backend espera al residente (evento `awaiting_resident`).
  const awaitingResidentRef = useRef(false);
  // La decisión del residente se muestra una sola vez por llamada.
  const residentOutcomeShownRef = useRef(false);
  // Error del transporte pendiente: si no hay señales de vida, se corta la llamada.
  const transportErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Red de seguridad: `maxCallSeconds` + margen.
  const maxCallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // `session.closed` por el canal de voz a la espera del `call_ended` del socket.
  const sessionClosedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Cada intento de conexión tiene un número; "Cambiar Casa" o desmontar lo invalidan.
  const connectAttemptRef = useRef(0);
  // Aborta el `connectLiveVoice` en curso (peer + micrófono) sin esperar el timeout de arranque.
  const connectAbortRef = useRef<AbortController | null>(null);
  // Hay un intento de conexión que aún no tiene `sessionIdRef` o `session.started`.
  const connectingRef = useRef(false);
  // `call_ended` que llegó por el socket antes de conocer el sessionId (la respuesta del POST).
  const earlyCallEndedRef = useRef<Map<string, VoiceCallEndReason>>(new Map());
  // Micrófono de la llamada: tras el traspaso lo publica la llamada directa y este componente lo detiene al final.
  const microphoneRef = useRef<MediaStream | null>(null);
  const directCallRef = useRef<VisitorDirectCall | null>(null);
  // Sofía ya no está (`call_ended handoff`): su fin no es el de la sesión.
  const handedOffRef = useRef(false);
  const handoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // `/status` de respaldo mientras se espera la decisión tras la llamada directa.
  const directStatusPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /**
   * Cierra la sesión de voz en el backend, una sola vez (idempotente allá).
   * Si la red falla, el cierre queda en cola y se reintenta al volver la conexión.
   */
  const endBackendSession = useCallback(async (reason: KioskFinalStatus = 'completed') => {
    const currentSessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    if (currentSessionId) {
      await kioskEndSessionQueue.endVoiceOrQueue(currentSessionId, reason);
    }
  }, []);

  const clearCallTimers = useCallback(() => {
    clearTimer(transportErrorTimerRef);
    clearTimer(maxCallTimerRef);
    clearTimer(sessionClosedTimerRef);
    clearTimer(handoffTimerRef);
    if (directStatusPollRef.current !== null) {
      clearInterval(directStatusPollRef.current);
      directStatusPollRef.current = null;
    }
  }, []);

  /** Cierra la conexión WebRTC local (canal, peer, micrófono y audio). */
  const closeVoice = useCallback(() => {
    // Una conexión todavía en curso (sin `session.started`) se corta ya, no a los 20 s.
    const pending = connectAbortRef.current;
    connectAbortRef.current = null;
    pending?.abort();
    closingAssistRef.current?.stop();
    closingAssistRef.current = null;
    setIsClosingSoon(false);
    const voice = voiceRef.current;
    voiceRef.current = null;
    try {
      voice?.close();
    } catch {
      // La voz ya estaba cerrada.
    }
    // La llamada directa y el micrófono que quedó tras el traspaso se liberan con todo lo demás.
    const direct = directCallRef.current;
    directCallRef.current = null;
    direct?.dispose();
    if (handedOffRef.current) {
      microphoneRef.current?.getTracks().forEach((track) => track.stop());
    }
    microphoneRef.current = null;
    handedOffRef.current = false;
    setDirectCall(null);
  }, []);

  /** Vuelve al inicio sin tocar la llamada: borra lo que escribió el visitante y los avisos. */
  const resetUi = useCallback(() => {
    setIsConnected(false);
    setConversationState('idle');
    setSessionId(null);
    setCallEnded(false);
    setCollectedData({});
    setSystemNotices([]);
    setSpeechTurns([]);
    setTargetHouse(null);
    setConsentHouse(null);
    setError(null);
    setIsUnpairOpen(false);
    setIsPolicyOpen(false);
    setHomePath('dial');
    setDialResetKey((current) => current + 1);
    awaitingResidentRef.current = false;
  }, []);

  /**
   * Corta lo que haya en curso sin esperar a la red: invalida un intento de
   * conexión, apaga timers, cierra la voz y manda (o encola) el cierre de la
   * sesión del backend.
   */
  const abortCall = useCallback(
    (reason: KioskFinalStatus) => {
      connectAttemptRef.current += 1;
      clearCallTimers();
      closeVoice();
      void endBackendSession(reason).catch(() => undefined);
    },
    [clearCallTimers, closeVoice, endBackendSession],
  );

  /**
   * Corte de conexión a mitad de llamada o de espera (transporte de voz caído,
   * o sin red más allá del margen): se cierra todo lo local, se avisa al
   * visitante y la vista vuelve sola al inicio.
   */
  const handleConnectionLost = useCallback(
    (reason: KioskFinalStatus = 'cancelled') => {
      if (!mountedRef.current) {
        return;
      }
      abortCall(reason);
      resetUi();
      setNotice('connection-lost');
    },
    [abortCall, resetUi],
  );

  /**
   * Un error del transporte puede ser puntual (el servidor rechazó un evento) o
   * el aviso de un enlace roto. Si en unos segundos no llega ninguna señal de
   * vida, se trata como corte; la primera señal cancela este plazo.
   */
  const armTransportErrorCut = useCallback(() => {
    if (transportErrorTimerRef.current !== null) {
      return;
    }
    transportErrorTimerRef.current = setTimeout(() => {
      transportErrorTimerRef.current = null;
      handleConnectionLost('cancelled');
    }, KIOSK_TRANSPORT_ERROR_GRACE_MS);
  }, [handleConnectionLost]);

  // Vigía de la sesión: la actividad de la llamada (no solo los toques) lo reinicia.
  const callActivity = useIdleTimeout({
    timeoutMs: KIOSK_WATCHDOG_MS,
    enabled: !isIdleAtDialPad && notice === null,
    onIdle: () => {
      abortCall('timeout');
      resetUi();
    },
  });

  /**
   * Cuelga la llamada ("Terminar llamada", ya confirmada): cierra la voz y la sesión del backend. Hablando con el
   * residente, cuelga SOLO esa conversación: la solicitud sigue esperando su decisión.
   */
  const disconnectSession = useCallback(async () => {
    const direct = directCallRef.current;
    if (direct?.isLive()) {
      direct.hangUp();
      return;
    }
    connectAttemptRef.current += 1;
    clearCallTimers();
    closeVoice();

    // El resultado (transcripción y datos) queda a la vista, como cuando cuelga el backend.
    setIsConnected(false);
    setConversationState('idle');
    setSessionId(null);
    setCallEnded(true);
    // Si se esperaba al residente y el visitante cuelga, ya no hay respuesta que esperar.
    setCollectedData((prev) =>
      prev.residentResponse === 'pending' ? { ...prev, residentResponse: 'unanswered' } : prev,
    );
    awaitingResidentRef.current = false;

    try {
      await endBackendSession('completed');
    } catch (err) {
      if (mountedRef.current) {
        setError(getUserFacingErrorMessage(err, 'No se pudo cerrar la sesión del conserje'));
      }
    }
  }, [clearCallTimers, closeVoice, endBackendSession]);

  // Habla (ordenada por la línea de tiempo de la sesión) y avisos del sistema: cada aviso va después
  // del último turno que ya existía cuando llegó, sin depender de la hora de inicio del habla.
  const transcriptMessages = useMemo<TranscriptMessage[]>(() => {
    const speech: TranscriptMessage[] = speechTurns.map((turn) => ({
      id: turn.id,
      role: turn.speaker === 'visitor' ? 'user' : 'assistant',
      kind: 'speech',
      content: turn.text,
      timestamp: new Date(turn.startedAt),
    }));
    // anchors[i] = avisos que van justo después del turno i (-1: antes de todos).
    const anchors = new Map<number, TranscriptMessage[]>();
    for (const notice of [...systemNotices].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())) {
      const noticeAt = notice.timestamp.getTime();
      let anchor = -1;
      speechTurns.forEach((turn, index) => {
        if (turn.startedAt <= noticeAt) {
          anchor = index;
        }
      });
      anchors.set(anchor, [...(anchors.get(anchor) ?? []), notice]);
    }
    return [...(anchors.get(-1) ?? []), ...speech.flatMap((message, index) => [message, ...(anchors.get(index) ?? [])])];
  }, [speechTurns, systemNotices]);

  const addSystemNotice = useCallback((content: string) => {
    setSystemNotices((prev) => [
      ...prev,
      { id: `system-${Date.now()}-${prev.length}`, role: 'assistant', kind: 'system', content, timestamp: new Date() },
    ]);
  }, []);

  /**
   * Sincroniza los paneles de UI (datos recolectados / espera de respuesta)
   * con el resultado de una tool que ejecutó el BACKEND (`concierge:voice_event`
   * `tool_result`). Es lógica de presentación: el fin de la llamada llega en
   * `call_ended`, no se deduce de `finalizar_llamada`.
   */
  const applyToolResultToUi = (toolName: string, result: ToolExecutionResponse) => {
    callActivity.reset();
    if (!result.success || !isRecord(result.data)) {
      return;
    }

    const data = result.data;

    switch (toolName) {
      case 'guardar_datos_visitante': {
        if (!isRecord(data.saved)) break;
        const saved = data.saved;
        setCollectedData((prev) => ({
          ...prev,
          visitorName: typeof saved.nombre === 'string' ? saved.nombre : prev.visitorName,
          visitorRut: typeof saved.rut === 'string' ? saved.rut : prev.visitorRut,
          vehiclePlate: typeof saved.patente === 'string' ? saved.patente : prev.vehiclePlate,
          visitReason: typeof saved.motivo === 'string' ? saved.motivo : prev.visitReason,
          destinationHouse: typeof saved.casa === 'string' ? saved.casa : prev.destinationHouse,
        }));
        break;
      }
      case 'buscar_residente': {
        // El kiosko recibe ids y conteo, nunca nombres: solo se toma el código
        // exacto de la casa ("303" -> "A-303") para el panel.
        if (data.encontrado === true && typeof data.casa === 'string' && data.casa.trim() !== '') {
          const house = data.casa.trim();
          setCollectedData((prev) => ({ ...prev, destinationHouse: house }));
        }
        break;
      }
      case 'notificar_residente': {
        // Solo con la notificación efectivamente enviada hay una respuesta que esperar.
        if (data.notificado !== true) break;
        const notifiedCount =
          typeof data.cantidad_notificados === 'number' ? data.cantidad_notificados : undefined;
        residentOutcomeShownRef.current = false;
        setCollectedData((prev) => ({
          ...prev,
          residentName: describeNotifiedResidents(prev.destinationHouse, notifiedCount),
          residentResponse: 'pending',
        }));
        break;
      }
      default:
        break;
    }
  };

  /**
   * Muestra la decisión del residente (solo DISPLAY: el backend la inyecta a
   * la voz). Fail-closed, ver `buildResidentOutcomeMessages`. Una vez por llamada.
   * `access`: qué se abre (puerta o portón), si el backend lo informa.
   */
  const showResidentOutcome = (outcome: KioskWaitOutcome, access: KioskQrAccess | null = null) => {
    if (residentOutcomeShownRef.current) {
      return;
    }
    residentOutcomeShownRef.current = true;
    callActivity.reset();
    awaitingResidentRef.current = false;
    const messages = buildResidentOutcomeMessages(outcome, access);
    setCollectedData((prev) => ({ ...prev, residentResponse: messages.panelResponse }));
    addSystemNotice(messages.transcript);
    // Tras el traspaso nadie más cierra la llamada: con la conversación terminada, este es el final.
    const direct = directCallRef.current;
    if (handedOffRef.current && (direct === null || !direct.isLive())) {
      finishAfterDirectCall();
    }
  };

  /**
   * El backend colgó (`call_ended`) o el canal de voz se cerró: se libera lo
   * local SIN llamar a `/end` (el backend ya cerró). Con `error` es un corte;
   * en cualquier otro caso el resultado queda unos segundos a la vista.
   */
  const handleCallEnded = (reason: VoiceCallEndReason) => {
    if (!mountedRef.current) {
      return;
    }
    connectAttemptRef.current += 1;
    clearCallTimers();
    closeVoice();
    sessionIdRef.current = null;

    if (reason === 'error') {
      resetUi();
      setNotice('connection-lost');
      return;
    }

    if (awaitingResidentRef.current && (reason === 'timeout' || reason === 'closed')) {
      showResidentOutcome(reason === 'timeout' ? 'no-response' : 'closed');
    }
    awaitingResidentRef.current = false;
    setIsConnected(false);
    setConversationState('idle');
    setSessionId(null);
    setCallEnded(true);
  };

  const handleVoiceEvent = (event: ConciergeVoiceEvent) => {
    if (event.sessionId !== sessionIdRef.current) {
      // Carrera de arranque: el `call_ended` puede llegar antes que la respuesta del POST
      // (aún no hay sessionId). Se guarda para aplicarlo en cuanto se conozca.
      if (event.type === 'call_ended' && connectingRef.current && sessionIdRef.current === null) {
        earlyCallEndedRef.current.set(event.sessionId, event.reason);
      }
      return;
    }
    switch (event.type) {
      case 'tool_result':
        applyToolResultToUi(event.tool, event.result);
        break;
      case 'awaiting_resident':
        callActivity.reset();
        awaitingResidentRef.current = event.waiting;
        if (event.waiting) {
          // Una espera que empieza después de una decisión es una ronda nueva (la visita insistió o se volvió a
          // avisar): la decisión anterior deja de valer en pantalla y la siguiente se muestra.
          residentOutcomeShownRef.current = false;
          setCollectedData((prev) => ({
            ...prev,
            residentName: prev.residentName ?? describeNotifiedResidents(prev.destinationHouse),
            residentResponse: 'pending',
          }));
        }
        break;
      case 'closing':
        // Con la llamada directa no hay cierre ordenado de Sofía: el aviso no aparece.
        if (handedOffRef.current || directCallRef.current !== null) {
          break;
        }
        // Cierre ordenado: aviso en pantalla y corte asistido por el audio real (si se puede medir).
        callActivity.reset();
        setIsClosingSoon(true);
        closingAssistRef.current?.beginClosing(event.expectFarewell);
        break;
      case 'closing_cancelled':
        setIsClosingSoon(false);
        closingAssistRef.current?.cancelClosing();
        break;
      case 'call_ended':
        if (event.reason === 'handoff') {
          handOffToResident();
          break;
        }
        // Tras el traspaso la llamada de Sofía ya no existe: su fin no es el de la sesión.
        if (handedOffRef.current || directCallRef.current !== null) {
          break;
        }
        handleCallEnded(event.reason);
        break;
      case 'direct_call':
        if (event.phase === 'ringing') {
          startDirectCall(event);
        } else {
          directCallRef.current?.handle(event);
        }
        break;
    }
  };

  // ------------------------------------------------------- llamada directa (§17)

  /** Detiene el micrófono que quedó tras el traspaso (idempotente). */
  const stopDirectCallMicrophone = () => {
    const microphone = microphoneRef.current;
    microphoneRef.current = null;
    microphone?.getTracks().forEach((track) => track.stop());
  };

  /**
   * Terminó SOLO la voz de Sofía: se cierra su par de OpenAI. El micrófono queda para el residente solo si la llamada
   * directa sigue viva (o aún no llega su `ringing`); si ya terminó, se detiene ahora (revisión G).
   */
  const handOffToResident = () => {
    if (!isConnected || handedOffRef.current) {
      return;
    }
    handedOffRef.current = true;
    const keepMicrophone = directCallRef.current === null || directCallRef.current.isLive();
    clearTimer(sessionClosedTimerRef);
    clearTimer(transportErrorTimerRef);
    // Su tope era el de la llamada con Sofía; la llamada directa trae el suyo.
    clearTimer(maxCallTimerRef);
    closingAssistRef.current?.stop();
    closingAssistRef.current = null;
    setIsClosingSoon(false);
    const voice = voiceRef.current;
    voiceRef.current = null;
    try {
      voice?.close(keepMicrophone ? { keepMicrophone: true } : undefined);
    } catch {
      // Ya estaba cerrada.
    }
    if (!keepMicrophone) {
      stopDirectCallMicrophone();
    }
    setConversationState('idle');
    setError(null);
    callActivity.reset();
    if (directCallRef.current === null) {
      // El `ringing` va antes que el traspaso; si no llegó, se espera un momento y se cierra.
      handoffTimerRef.current = setTimeout(() => {
        handoffTimerRef.current = null;
        if (directCallRef.current === null) {
          handleCallEnded('closed');
        }
      }, KIOSK_HANDOFF_WITHOUT_RINGING_MS);
    }
  };

  const startDirectCall = (event: Extract<DirectCallVisitorEvent, { phase: 'ringing' }>) => {
    const currentSessionId = sessionIdRef.current;
    const microphone = microphoneRef.current;
    if (directCallRef.current !== null || currentSessionId === null || microphone === null) {
      return;
    }
    clearTimer(maxCallTimerRef);
    clearTimer(handoffTimerRef);
    closingAssistRef.current?.stop();
    closingAssistRef.current = null;
    setIsClosingSoon(false);
    // Revisión H: Sofía ya no debe oír a la visita tras su frase de traspaso (misma pista que irá por WHIP).
    voiceRef.current?.muteOutgoing?.();
    // El residente suena en su propio elemento: Sofía puede estar terminando su frase.
    const audio = new Audio();
    audio.autoplay = true;
    const direct = new VisitorDirectCall(event, {
      api: {
        signal: (kind, callId, offer) => ConciergeAPI.kioskSignalDirectCall(currentSessionId, kind, callId, offer),
        end: async () => {
          await ConciergeAPI.kioskEndDirectCall(currentSessionId);
        },
      },
      microphone,
      audio,
      onChange: (state) => directChangeHandlerRef.current(direct, state),
    });
    directCallRef.current = direct;
    setDirectCall(direct.getState());
    addSystemNotice('El residente tomó la llamada.');
    callActivity.reset();
    direct.start();
  };

  const handleDirectCallChange = (direct: VisitorDirectCall, state: VisitorDirectCallState) => {
    if (directCallRef.current !== direct || !mountedRef.current) {
      return;
    }
    setDirectCall(state);
    callActivity.reset();
    if (state.phase !== 'ended') {
      return;
    }
    // La conversación terminó: el micrófono ya no hace falta, tampoco durante la espera de la decisión. Antes del
    // traspaso sigue siendo de la voz de Sofía (se detiene en `handOffToResident`).
    if (handedOffRef.current) {
      stopDirectCallMicrophone();
    }
    if (residentOutcomeShownRef.current) {
      finishAfterDirectCall();
      return;
    }
    if (state.requestPending) {
      addSystemNotice('Terminó la conversación con el residente.');
      awaitingResidentRef.current = true;
      setCollectedData((prev) => ({ ...prev, residentResponse: 'pending' }));
      startDirectStatusPoll();
      return;
    }
    if (state.cause === 'decided') {
      // La decisión llega por `visitor:response`; `/status` de respaldo.
      startDirectStatusPoll();
      return;
    }
    handleCallEnded('closed');
  };

  /** La decisión ya se mostró y la conversación terminó: fin de la llamada (nadie más la cierra). */
  const finishAfterDirectCall = () => {
    handleCallEnded('finalized');
  };

  const startDirectStatusPoll = () => {
    if (directStatusPollRef.current !== null) {
      return;
    }
    directStatusPollRef.current = setInterval(() => {
      const currentSessionId = sessionIdRef.current;
      if (currentSessionId === null) {
        return;
      }
      ConciergeAPI.getKioskSessionStatus(currentSessionId).then(
        (status) => {
          if (sessionIdRef.current !== currentSessionId) {
            return;
          }
          const reading = interpretKioskSessionStatus(status);
          if (reading.kind === 'resolved') {
            residentOutcomeHandlerRef.current(reading.outcome, readResidentResponseAccess(status));
          } else if (reading.kind === 'closed') {
            handleCallEnded('closed');
          } else {
            // El backend acota la espera (vence la solicitud): mientras tanto el vigía no corta.
            callActivity.reset();
          }
        },
        () => undefined,
      );
    }, KIOSK_DIRECT_CALL_STATUS_POLL_MS);
  };

  // Los listeners del socket se registran una vez y leen siempre la versión vigente.
  const voiceEventHandlerRef = useRef(handleVoiceEvent);
  const residentOutcomeHandlerRef = useRef(showResidentOutcome);
  const directChangeHandlerRef = useRef(handleDirectCallChange);
  useEffect(() => {
    voiceEventHandlerRef.current = handleVoiceEvent;
    residentOutcomeHandlerRef.current = showResidentOutcome;
    directChangeHandlerRef.current = handleDirectCallChange;
  });

  // Eventos de la llamada ejecutados por el backend (`concierge:voice_event`).
  useEffect(() => {
    return kioskSocket.on(CONCIERGE_VOICE_EVENT, (payload) => {
      const event = parseConciergeVoiceEvent(payload);
      if (event) {
        voiceEventHandlerRef.current(event);
      }
    });
  }, []);

  // Respuesta del residente, solo para mostrarla (el backend se la comunica a la voz).
  useEffect(() => {
    if (!sessionId) {
      return;
    }
    return kioskSocket.on(`visitor:response:${sessionId}`, (payload) => {
      const outcome = interpretResidentResponsePayload(payload, sessionId);
      if (outcome) {
        residentOutcomeHandlerRef.current(outcome, readResidentResponseAccess(payload));
      }
    });
  }, [sessionId]);

  /**
   * Inicializa y conecta la sesión del conserje digital
   * @param houseNumber Número de casa marcado desde el DialPad
   */
  const connectSession = async (houseNumber: string) => {
    const attempt = connectAttemptRef.current + 1;
    connectAttemptRef.current = attempt;
    // Sigue vigente si la vista está montada y nadie lo canceló ("Cambiar Casa").
    const isCurrentAttempt = () => mountedRef.current && connectAttemptRef.current === attempt;
    let startedSessionId: string | null = null;
    let microphone: MediaStream | null = null;
    // `call_ended` ya recibido para la sesión de este intento antes de arrancar la voz.
    let endedEarlyReason: VoiceCallEndReason | null = null;
    const abortController = new AbortController();

    /**
     * Cierra la sesión del backend de ESTE intento si todavía es la vigente
     * (si ya la cerró "Cambiar Casa" o el desmontaje, `sessionIdRef` no la tiene).
     */
    const releaseStartedSession = () => {
      if (startedSessionId !== null && sessionIdRef.current === startedSessionId) {
        void endBackendSession('cancelled').catch(() => undefined);
      }
    };

    // El panel de desemparejar no debe reaparecer al volver al teclado.
    setIsUnpairOpen(false);

    try {
      setError(null);
      setCallEnded(false);
      setConversationState('processing');

      // 0. Permisos de micrófono ANTES de cualquier cosa (y solo tras el "Continuar" del aviso)
      try {
        microphone = await requestKioskMicrophone();
      } catch {
        if (!isCurrentAttempt()) {
          return;
        }
        setConsentHouse(null);
        setError('No se pudo acceder al micrófono. Por favor, permite el acceso al micrófono.');
        setConversationState('error');
        return;
      }
      // "Cancelar" mientras el navegador pedía el permiso: no se abre nada.
      if (!isCurrentAttempt()) {
        microphone.getTracks().forEach((track) => track.stop());
        return;
      }

      microphoneRef.current = microphone;
      handedOffRef.current = false;

      // 1. Casa marcada
      setConsentHouse(null);
      setTargetHouse(houseNumber);
      setSystemNotices([]);
      setSpeechTurns([]);
      setCollectedData({ destinationHouse: houseNumber });
      awaitingResidentRef.current = false;
      residentOutcomeShownRef.current = false;

      // 2. Offer WebRTC → backend (que lo intercambia con OpenAI) → answer.
      //    El socketId es el del socket del kiosko en `/hub`.
      earlyCallEndedRef.current.clear();
      connectingRef.current = true;
      connectAbortRef.current = abortController;
      const connection = await connectLiveVoice({
        microphone,
        signal: abortController.signal,
        startTimeoutMs: KIOSK_VOICE_CONNECT_TIMEOUT_MS,
        negotiate: async (sdpOffer) => {
          const response = await ConciergeAPI.startVoiceSession({
            houseNumber,
            sdpOffer,
            socketId: kioskSocket.getSocketId(),
          });
          startedSessionId = response.sessionId;
          if (!isCurrentAttempt()) {
            // Cancelado mientras se creaba: la sesión nueva no debe quedar viva.
            void kioskEndSessionQueue.endVoiceOrQueue(response.sessionId, 'cancelled').catch(() => undefined);
            throw new Error('Conexión de voz cancelada');
          }
          const earlyReason = earlyCallEndedRef.current.get(response.sessionId);
          if (earlyReason !== undefined) {
            // El backend ya colgó (no hay nada que cerrar): se aborta sin esperar `session.started`.
            endedEarlyReason = earlyReason;
            startedSessionId = null;
            throw new Error('Conexión de voz cancelada');
          }
          sessionIdRef.current = response.sessionId;
          setSessionId(response.sessionId);
          return response;
        },
        callbacks: {
          onActivity: (activity: LiveVoiceActivity) => {
            if (!isCurrentAttempt()) {
              return;
            }
            callActivity.reset();
            // Cualquier señal de vida tras un error: el error no era fatal.
            if (transportErrorTimerRef.current !== null) {
              clearTimer(transportErrorTimerRef);
              setError(null);
            }
            setConversationState(activity);
          },
          onTranscriptDelta: ({ speaker, delta, startMs, endMs }: LiveVoiceTranscriptDelta) => {
            if (!isCurrentAttempt()) {
              return;
            }
            const timing = startMs === undefined ? null : { startMs, endMs: endMs ?? startMs };
            setSpeechTurns((prev) => appendTranscriptDelta(prev, speaker, delta, Date.now(), timing));
          },
          onConnectionStateChange: (state) => {
            if (!isCurrentAttempt() || voiceRef.current === null || directCallRef.current !== null) {
              return;
            }
            if (state === 'failed' || state === 'closed') {
              handleConnectionLost('cancelled');
            } else if (state === 'disconnected') {
              armTransportErrorCut();
            } else if (state === 'connected' && transportErrorTimerRef.current !== null) {
              clearTimer(transportErrorTimerRef);
              setError(null);
            }
          },
          onError: () => {
            // El mensaje/código del servidor (OpenAI) no se muestra en la pantalla pública.
            if (!isCurrentAttempt() || directCallRef.current !== null || handedOffRef.current) {
              return;
            }
            setError(VOICE_TRANSPORT_ERROR_MESSAGE);
            setConversationState('error');
            armTransportErrorCut();
          },
          onSessionClosed: () => {
            if (
              !isCurrentAttempt() ||
              voiceRef.current === null ||
              directCallRef.current !== null ||
              sessionClosedTimerRef.current !== null
            ) {
              return;
            }
            // El `call_ended` del socket trae el motivo real; si no llega, se cierra igual.
            sessionClosedTimerRef.current = setTimeout(() => {
              sessionClosedTimerRef.current = null;
              // Traspaso al residente: Sofía cerró su sesión, la llamada sigue.
              if (handedOffRef.current || directCallRef.current !== null) {
                return;
              }
              handleCallEnded('closed');
            }, KIOSK_SESSION_CLOSED_GRACE_MS);
          },
        },
      });

      // Cancelado o desmontado durante la conexión (p. ej. un 401 desemparejó el kiosko).
      if (!isCurrentAttempt()) {
        connection.close();
        releaseStartedSession();
        return;
      }

      voiceRef.current = connection;
      // Corte asistido: cuando el backend anuncia el cierre, el kiosko cuelga (`/end` de siempre) en cuanto Sofía
      // terminó de sonar y el visitante no habla. El `call_ended` del backend libera lo local, como siempre.
      closingAssistRef.current = startCallClosingAssist(connection, () => {
        const currentSessionId = sessionIdRef.current;
        if (currentSessionId !== null && isCurrentAttempt()) {
          void kioskEndSessionQueue.endVoiceOrQueue(currentSessionId, 'completed').catch(() => undefined);
        }
      });
      setIsConnected(true);
      setConversationState('speaking'); // El agente habla primero

      // Red de seguridad: el backend ya corta a `maxCallSeconds`.
      clearTimer(maxCallTimerRef);
      maxCallTimerRef.current = setTimeout(
        () => {
          maxCallTimerRef.current = null;
          abortCall('timeout');
          resetUi();
        },
        connection.session.maxCallSeconds * 1000 + KIOSK_CALL_MAX_MARGIN_MS,
      );
    } catch (err) {
      // Falló al abrir la voz (409/502/timeout...): se cierra todo para que la
      // sesión no quede viva. `connectLiveVoice` ya liberó la peer connection.
      microphone?.getTracks().forEach((track) => track.stop());
      releaseStartedSession();

      if (!isCurrentAttempt()) {
        return;
      }
      if (endedEarlyReason !== null) {
        // El backend colgó durante el arranque: mismo desenlace que un `call_ended` normal.
        earlyCallEndedRef.current.clear();
        connectAbortRef.current = null;
        setSessionId(null);
        resetUi();
        if (endedEarlyReason === 'error') {
          setNotice('connection-lost');
        }
        return;
      }
      setSessionId(null);
      setError(describeVoiceStartError(err));
      setConversationState('error');
    } finally {
      connectingRef.current = false;
      earlyCallEndedRef.current.clear();
      if (connectAbortRef.current === abortController) {
        connectAbortRef.current = null;
      }
    }
  };

  /**
   * "Cambiar Casa": vuelve al teclado. Invalida un intento de conexión en
   * curso y cierra la sesión del backend si quedó una abierta.
   */
  const handleChangeHouse = () => {
    connectAttemptRef.current += 1;
    clearCallTimers();
    closeVoice();
    void endBackendSession('cancelled').catch(() => undefined);
    setSessionId(null);
    setCallEnded(false);
    awaitingResidentRef.current = false;
    setSystemNotices([]);
    setSpeechTurns([]);
    setTargetHouse(null);
    setCollectedData({});
    setError(null);
    setConversationState('idle');
  };

  /**
   * El visitante marcó una casa: primero el aviso de privacidad (§5.2; los textos legales publicados dicen que
   * el micrófono solo se enciende después de "Continuar"). El micrófono y la sesión se piden recién ahí.
   */
  const handleDial = (houseNumber: string) => {
    setIsUnpairOpen(false);
    setIsPolicyOpen(false);
    setError(null);
    setConsentHouse(houseNumber);
  };

  const handleConsentContinue = () => {
    if (consentHouse !== null) {
      void connectSession(consentHouse);
    }
  };

  /** "Cancelar" el aviso: vuelve al teclado sin sesión (invalida un permiso en curso). */
  const handleConsentCancel = useCallback(() => {
    connectAttemptRef.current += 1;
    setConsentHouse(null);
    setConversationState('idle');
  }, []);

  // Socket del kiosko en `/hub` mientras la vista esté montada con esta credencial.
  useEffect(() => {
    kioskSocket.connect(credential);
    return () => {
      kioskSocket.disconnect();
    };
  }, [credential]);

  // Limpieza al desmontar: timers, voz y sesión del backend abierta.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCallTimers();
      closeVoice();
      // Best-effort: tras un 401 ya no hay credencial y esto falla en silencio.
      void endBackendSession('cancelled').catch(() => undefined);
    };
  }, [clearCallTimers, closeVoice, endBackendSession]);

  // Con la red de vuelta se vacía la cola de cierres de sesión que no pudieron salir.
  useEffect(() => {
    if (connectivityStatus === 'online') {
      void kioskEndSessionQueue.flush();
    }
  }, [connectivityStatus]);

  // Sin red (o sin backend) en plena llamada: pasado el margen se da por cortada.
  const hasCall = sessionId !== null || isConnected;
  useEffect(() => {
    if (!hasCall || connectivityStatus === 'online') {
      return;
    }
    const timer = setTimeout(() => handleConnectionLost('timeout'), KIOSK_CALL_OFFLINE_GRACE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [hasCall, connectivityStatus, handleConnectionLost]);

  // Llamada terminada (por quien sea): el resultado queda a la vista y la vista vuelve sola al
  // inicio tras KIOSK_CALL_ENDED_IDLE_MS sin interacción (toques, scroll interno o teclas la reinician).
  useIdleTimeout({
    timeoutMs: KIOSK_CALL_ENDED_IDLE_MS,
    enabled: callEnded && notice === null,
    onIdle: resetUi,
  });

  // El aviso de corte se retira solo y deja la vista en el inicio.
  useEffect(() => {
    if (notice === null) {
      return;
    }
    const timer = setTimeout(() => setNotice(null), KIOSK_CONNECTION_LOST_NOTICE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  // Inactividad: sin llamada activa, 60 s sin toques devuelven al inicio y limpian lo escrito.
  useIdleTimeout({
    timeoutMs: KIOSK_IDLE_RESET_MS,
    enabled: !isConnected && conversationState !== 'processing' && notice === null && !isScreensaverOn,
    onIdle: () => {
      abortCall('cancelled');
      resetUi();
    },
  });

  // Salvapantallas: solo en el inicio, nunca con una llamada ni con la espera del residente.
  const canSleep =
    isIdleAtDialPad &&
    homePath === 'dial' &&
    notice === null &&
    consentHouse === null &&
    !isUnpairOpen &&
    !isPolicyOpen &&
    conversationState !== 'processing';
  useIdleTimeout({
    timeoutMs: KIOSK_SCREENSAVER_AFTER_MS,
    enabled: canSleep && !isScreensaverOn,
    onIdle: () => setIsScreensaverOn(true),
  });
  useEffect(() => {
    if (!canSleep) {
      setIsScreensaverOn(false);
    }
  }, [canSleep]);

  const handleSelectPath = (path: KioskHomePath) => {
    setError(null);
    setIsUnpairOpen(false);
    setHomePath(path);
  };

  const isCoveredByOverlay = connectivityStatus !== 'online' || isScreensaverOn;

  // El aviso solo existe en el teclado del inicio: si el kiosko pasa a otra pantalla, a una llamada, a un
  // aviso de corte o queda tapado (sin conexión, salvapantallas), se cierra y no reaparece al volver.
  const isPolicyAvailable =
    notice === null && isIdleAtDialPad && consentHouse === null && homePath === 'dial' && !isCoveredByOverlay;
  useEffect(() => {
    if (!isPolicyAvailable) {
      setIsPolicyOpen(false);
    }
  }, [isPolicyAvailable]);

  // Casa que se muestra en la barra de la llamada: el código exacto que halló Sofía, o la marcada.
  const houseLabel = collectedData.destinationHouse ?? targetHouse;
  const isAwaitingResident = isConnected && collectedData.residentResponse === 'pending';

  return (
    <>
      {/*
        Vista kiosko de pantalla fija: la altura es la del viewport dinámico, sin scroll de
        página. Cada pantalla es una columna cuyos hijos flexibles (transcripción, teclado,
        cámara) se encogen con `min-h-0` y solo desplazan su propio interior.
      */}
      <div
        // Con el aviso de "sin conexión" o el salvapantallas encima, lo de abajo queda inerte.
        inert={isCoveredByOverlay}
        className="flex h-dvh flex-col overflow-hidden overscroll-none bg-black pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
      >
        <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col">
          {/* Error Alert */}
          {error && (
            <div className="mb-2 shrink-0">
              <div role="alert" className="flex items-start gap-3 rounded-xl border-2 border-red-200 bg-red-50 p-3 shadow-lg dark:border-red-800 dark:bg-red-900/20">
                <ExclamationCircleIcon aria-hidden="true" className="size-6 shrink-0 text-red-600 dark:text-red-400" />
                <div className="min-w-0 flex-1">
                  <Subheading className="text-red-900 dark:text-red-100">Error</Subheading>
                  <Text className="text-red-700 dark:text-red-300">{error}</Text>
                </div>
              </div>
            </div>
          )}

          {/* Aviso: se perdió la conexión a mitad de la llamada o de la espera */}
          {notice === 'connection-lost' && (
            <div className="flex min-h-0 flex-1 flex-col justify-center">
              <KioskNotice
                tone="warning"
                title="Se perdió la conexión"
                detail="La llamada se cortó. Si necesita ingresar, use el citófono."
              >
                <Button color="cyan" onClick={() => setNotice(null)} className="mt-10 min-h-16 w-full items-center! text-lg!">
                  Volver al inicio
                </Button>
              </KioskNotice>
            </div>
          )}

          {/* Aviso de privacidad (casa marcada, antes del micrófono) */}
          {notice === null && isIdleAtDialPad && consentHouse !== null && (
            <KioskPrivacyNotice
              houseNumber={consentHouse}
              isStarting={conversationState === 'processing'}
              onContinue={handleConsentContinue}
              onCancel={handleConsentCancel}
            />
          )}

          {/* Inicio: los dos caminos (teclado o código QR), sin scroll */}
          {notice === null && isIdleAtDialPad && consentHouse === null && (
            <div className="flex min-h-0 flex-1 flex-col">
              {homePath === 'qr' ? (
                <KioskQrMode onExit={() => setHomePath('dial')} />
              ) : (
                <>
                  <KioskHomePaths selected={homePath} onSelect={handleSelectPath} />

                  <DialPad
                    key={dialResetKey}
                    onCall={handleDial}
                    disabled={conversationState === 'processing'}
                  />

                  <button
                    type="button"
                    onClick={() => setIsPolicyOpen(true)}
                    className="mx-auto mt-1 flex min-h-11 shrink-0 items-center rounded-md px-3 text-base font-medium text-zinc-300 underline decoration-zinc-400/50 underline-offset-4 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
                  >
                    Ver aviso de privacidad
                  </button>
                  <PrivacyPolicyDialog open={isPolicyOpen && isPolicyAvailable} onClose={() => setIsPolicyOpen(false)} />

                  {/*
                    Desemparejar: gesto de operador sin pista visible (mantener
                    presionado el identificador ~3 s) y luego el secret actual.
                    El hubId va enmascarado: el visitante no lee el identificador.
                    Es la única línea bajo el teclado: la pantalla no tiene footer.
                  */}
                  <p
                    {...unpairGesture}
                    tabIndex={0}
                    // touch-none: un leve movimiento del dedo no dispara `pointercancel` (scroll/pan del navegador).
                    className="mx-auto shrink-0 touch-none px-6 pt-1 font-mono text-[0.7rem] text-zinc-400 select-none [-webkit-touch-callout:none] dark:text-zinc-500"
                  >
                    Dispositivo {maskHubId(credential.hubId)}
                  </p>

                  {/* Superpuesto: abrirlo no agrega alto a la pantalla ni la hace desplazable. */}
                  {isUnpairOpen && (
                    <div className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-black/80 p-4">
                      <KioskUnpairPanel credential={credential} onCancel={() => setIsUnpairOpen(false)} />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Vista: Conversación (cuando está conectado O ya marcó) */}
          {notice === null && !isIdleAtDialPad && (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              {/* Casa + terminar llamada (arriba, lejos de la tecla "Llamar") */}
              <CallTopBar
                house={houseLabel}
                isConnected={isConnected}
                callEnded={callEnded}
                onHangUp={() => {
                  void disconnectSession();
                }}
                onLeave={handleChangeHouse}
              />

              {/* Estado de la llamada */}
              <section
                aria-label="Estado de la llamada"
                className="shrink-0 rounded-2xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
              >
                {directCall !== null && !callEnded ? (
                  <KioskDirectCallStatus
                    direct={directCall}
                    decided={collectedData.residentResponse !== undefined && collectedData.residentResponse !== 'pending'}
                    onHangUp={() => directCallRef.current?.hangUp()}
                    onResumePlayback={() => directCallRef.current?.resumePlayback()}
                  />
                ) : (
                <ConversationStatus
                  state={conversationState}
                  isConnected={isConnected}
                  awaitingResident={isAwaitingResident}
                  ended={callEnded}
                />
                )}
                {isConnected && isClosingSoon && directCall === null && (
                  <div role="status" className="mt-2 rounded-xl bg-zinc-100 px-3 py-2 dark:bg-zinc-800">
                    <p className="text-sm font-medium text-zinc-700 dark:text-zinc-200">La llamada terminará en unos segundos</p>
                    <div aria-hidden="true" className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                      <div className="h-full w-full animate-pulse rounded-full bg-cyan-500 motion-reduce:animate-none" />
                    </div>
                  </div>
                )}
                {/* Sin micrófono tras terminar: el visualizador solo existe con la llamada. */}
                {!callEnded && directCall === null && (
                <div className="mt-2">
                  <AudioVisualizer
                    compact
                    isActive={conversationState === 'listening' || conversationState === 'speaking'}
                    state={conversationState === 'listening' ? 'listening' : conversationState === 'speaking' ? 'speaking' : 'idle'}
                  />
                </div>
                )}
              </section>

              {/* Transcripción: toma el alto que sobra y desplaza solo su lista */}
              <TranscriptDisplay messages={transcriptMessages} />

              {/* Datos recolectados: bloque compacto de alto acotado */}
              <CollectedDataPanel data={collectedData} />
            </div>
          )}
        </div>
      </div>

      {isScreensaverOn && canSleep && <KioskScreensaver onWake={() => setIsScreensaverOn(false)} />}
      {connectivityStatus !== 'online' && <KioskOfflineOverlay status={connectivityStatus} />}
    </>
  );
}
