import { MicrophoneIcon, SpeakerWaveIcon, ArrowPathIcon, PhoneXMarkIcon } from '@heroicons/react/24/outline';
import { Strong } from '@/components/ui/Text';
import { Badge } from '@/components/ui/Badge';

export type ConversationState = 'idle' | 'listening' | 'speaking' | 'processing' | 'error';

interface ConversationStatusProps {
  state: ConversationState;
  isConnected: boolean;
  /** El backend espera la respuesta del residente. */
  awaitingResident?: boolean;
  /** La llamada terminó: se muestra el resultado, sin micrófono ni "Desconectado". */
  ended?: boolean;
}

/** Estado de la llamada en una sola fila compacta: ícono, quién habla y si hay conexión. */
export function ConversationStatus({ state, isConnected, awaitingResident = false, ended = false }: ConversationStatusProps) {
  const getStatusConfig = () => {
    switch (state) {
      case 'idle':
        return {
          icon: <MicrophoneIcon className="size-7" />,
          text: 'Esperando...',
          color: 'text-zinc-400 dark:text-zinc-500',
          bgColor: 'bg-zinc-100 dark:bg-zinc-800',
          pulseColor: '',
        };
      case 'listening':
        return {
          icon: <MicrophoneIcon className="size-7" />,
          text: 'Escuchando...',
          color: 'text-blue-600 dark:text-blue-400',
          bgColor: 'bg-blue-100 dark:bg-blue-900/30',
          pulseColor: 'animate-pulse',
        };
      case 'speaking':
        return {
          icon: <SpeakerWaveIcon className="size-7" />,
          text: 'Hablando...',
          color: 'text-green-600 dark:text-green-400',
          bgColor: 'bg-green-100 dark:bg-green-900/30',
          pulseColor: 'animate-pulse',
        };
      case 'processing':
        return {
          icon: <ArrowPathIcon className="size-7 animate-spin" />,
          text: 'Procesando...',
          color: 'text-indigo-600 dark:text-indigo-400',
          bgColor: 'bg-indigo-100 dark:bg-indigo-900/30',
          pulseColor: '',
        };
      case 'error':
        return {
          icon: <MicrophoneIcon className="size-7" />,
          text: 'Error de conexión',
          color: 'text-red-600 dark:text-red-400',
          bgColor: 'bg-red-100 dark:bg-red-900/30',
          pulseColor: '',
        };
    }
  };

  const config = ended
    ? {
        icon: <PhoneXMarkIcon className="size-7" />,
        text: 'Llamada terminada',
        color: 'text-zinc-500 dark:text-zinc-300',
        bgColor: 'bg-zinc-100 dark:bg-zinc-800',
        pulseColor: '',
      }
    : getStatusConfig();

  return (
    <div className="flex items-center gap-3">
      <div className={`shrink-0 rounded-full p-3 ${config.bgColor} ${config.pulseColor} transition-all duration-300`}>
        <div className={config.color}>{config.icon}</div>
      </div>

      <div className="min-w-0 flex-1">
        <Strong className={`block text-xl/7 ${config.color}`}>{config.text}</Strong>
        {awaitingResident && (
          <p className="text-sm/5 font-medium text-amber-600 dark:text-amber-300">Esperando al residente</p>
        )}
      </div>

      {ended ? (
        <Badge color="zinc" className="shrink-0">
          Finalizada
        </Badge>
      ) : isConnected ? (
        <Badge color="lime" className="flex shrink-0 items-center gap-2">
          <span className="size-2 animate-pulse rounded-full bg-green-500"></span>
          Conectado
        </Badge>
      ) : (
        <Badge color="red" className="flex shrink-0 items-center gap-2">
          <span className="size-2 rounded-full bg-red-500"></span>
          Desconectado
        </Badge>
      )}
    </div>
  );
}
