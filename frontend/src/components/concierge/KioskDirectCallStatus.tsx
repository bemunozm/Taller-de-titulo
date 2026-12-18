import { BellAlertIcon, PhoneArrowUpRightIcon, PhoneXMarkIcon, SpeakerWaveIcon, UserIcon, VideoCameraIcon } from '@heroicons/react/24/outline';
import { Strong } from '@/components/ui/Text';
import { Button } from '@/components/ui/Button';
import { CallDuration } from '@/components/direct-call/CallDuration';
import { describeVisitorCallEnd, VISITOR_DIRECT_CALL_TEXT } from '@/helpers/directCallMessages';
import type { VisitorDirectCallState } from '@/services/visitorDirectCall';
import { AudioVisualizer } from './AudioVisualizer';

interface KioskDirectCallStatusProps {
  direct: VisitorDirectCallState;
  /** Ya hay decisión del residente: lo que queda es mostrarla. */
  decided: boolean;
  /** Cuelga SOLO la conversación con el residente (la solicitud sigue esperando). */
  onHangUp: () => void;
  /** El navegador bloqueó el audio del residente (`playbackBlocked`): un toque lo reanuda. */
  onResumePlayback: () => void;
}

/**
 * Estado de la llamada directa con el residente en el kiosko fijo (reemplaza al de Sofía en la misma tarjeta, con
 * la misma altura aproximada: la pantalla no se desplaza). "Colgar" solo existe mientras el residente está en línea.
 */
export function KioskDirectCallStatus({ direct, decided, onHangUp, onResumePlayback }: KioskDirectCallStatusProps) {
  const live = direct.phase === 'ringing' || direct.phase === 'connected';
  let title: string;
  let detail: string;
  let tone: string;
  let Icon = PhoneArrowUpRightIcon;
  if (direct.phase === 'ringing') {
    title = 'Comunicando con el residente';
    detail = direct.mediaProblem ? VISITOR_DIRECT_CALL_TEXT.ringingProblem : 'Un momento. Cuando lo escuche, hable con normalidad.';
    tone = direct.mediaProblem ? 'text-amber-600 dark:text-amber-300' : 'text-cyan-600 dark:text-cyan-300';
  } else if (direct.phase === 'connected') {
    title = VISITOR_DIRECT_CALL_TEXT.connectedTitle;
    detail = direct.activity.remoteFlowing ? 'Hable con normalidad, frente al kiosko.' : VISITOR_DIRECT_CALL_TEXT.connectedNoAudio;
    tone = 'text-green-600 dark:text-green-400';
    Icon = UserIcon;
  } else if (decided || !direct.requestPending) {
    title = VISITOR_DIRECT_CALL_TEXT.decidedTitle;
    detail = VISITOR_DIRECT_CALL_TEXT.decidedDetail;
    tone = 'text-cyan-600 dark:text-cyan-300';
    Icon = BellAlertIcon;
  } else {
    title = VISITOR_DIRECT_CALL_TEXT.pendingTitle;
    detail = `${describeVisitorCallEnd(direct.cause)} Su respuesta aparecerá aquí.`;
    tone = 'text-amber-600 dark:text-amber-300';
    Icon = BellAlertIcon;
  }
  const pulse = direct.phase === 'ringing' || (direct.phase === 'ended' && !decided);

  return (
    <div>
      <div className="flex items-center gap-3">
        <div
          className={`shrink-0 rounded-full bg-zinc-100 p-3 dark:bg-zinc-800 ${tone} ${pulse ? 'animate-pulse motion-reduce:animate-none' : ''}`}
        >
          <Icon aria-hidden="true" className="size-7" />
        </div>
        <div className="min-w-0 flex-1">
          {/* Región viva: el cambio de fase se anuncia (no la duración). */}
          <p role="status">
            <Strong className={`block text-lg/6 ${tone}`}>{title}</Strong>
          </p>
          <p className="text-sm/5 text-zinc-600 dark:text-zinc-300">{detail}</p>
        </div>
        {direct.phase === 'connected' && direct.connectedAt !== null ? (
          <CallDuration
            since={direct.connectedAt}
            maxDurationMs={direct.maxDurationMs}
            className="shrink-0 text-base font-semibold text-green-600 dark:text-green-400"
          />
        ) : null}
      </div>
      {live && direct.entranceCamerasVisible ? (
        <p className="mt-2 flex items-center gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm/5 font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
          <VideoCameraIcon aria-hidden="true" className="size-5 shrink-0" />
          <span>{VISITOR_DIRECT_CALL_TEXT.cameraNotice}</span>
        </p>
      ) : null}
      {direct.phase === 'connected' ? (
        // En pantallas bajas se omite: la tarjeta no debe empujar los datos fuera de la vista sin scroll.
        <div className="mt-2 [@media(max-height:700px)]:hidden">
          <AudioVisualizer
            compact
            isActive={direct.activity.remoteSpeaking || direct.activity.localSpeaking}
            state={direct.activity.remoteSpeaking ? 'speaking' : direct.activity.localSpeaking ? 'listening' : 'idle'}
          />
        </div>
      ) : null}
      {live && direct.playbackBlocked ? (
        <Button outline onClick={onResumePlayback} className="mt-2 min-h-12 w-full items-center! text-base!">
          <SpeakerWaveIcon data-slot="icon" />
          Toca para escuchar
        </Button>
      ) : null}
      {live ? (
        <Button color="red" onClick={onHangUp} className="mt-2 min-h-12 w-full items-center! text-base!">
          <PhoneXMarkIcon data-slot="icon" />
          Colgar
        </Button>
      ) : null}
    </div>
  );
}
