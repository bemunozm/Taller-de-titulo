import { useEffect, useRef } from 'react';
import { UserIcon, CpuChipIcon, ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import { Badge } from '@/components/ui/Badge';

export interface TranscriptMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  /** `system`: aviso del kiosko (no es habla de nadie); por defecto `speech`. */
  kind?: 'speech' | 'system';
}

interface TranscriptDisplayProps {
  messages: TranscriptMessage[];
}

/**
 * Transcripción de la llamada. Ocupa el espacio flexible que le deja la
 * pantalla (el padre es una columna de altura fija) y desplaza SOLO su propia
 * lista, pegada siempre al último mensaje: la página nunca se mueve.
 */
export function TranscriptDisplay({ messages }: TranscriptDisplayProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const messageCount = messages.length;
  // Un turno que crece (deltas) también debe mantener el final a la vista.
  const lastLength = messages[messages.length - 1]?.content.length ?? 0;

  // La conversación crece hacia abajo: siempre se ve lo último que se dijo.
  useEffect(() => {
    const list = listRef.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [messageCount, lastLength]);

  return (
    <section
      aria-label="Transcripción"
      className="flex min-h-24 flex-1 flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ChatBubbleLeftRightIcon aria-hidden="true" className="size-5 text-blue-600 dark:text-blue-400" />
          <h2 className="text-base/6 font-semibold text-zinc-950 dark:text-white">Transcripción</h2>
        </div>
        {messages.length > 0 && <Badge color="zinc">{messages.length} mensajes</Badge>}
      </div>

      <div
        ref={listRef}
        role="log"
        aria-live="polite"
        aria-label="Transcripción de la conversación"
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pr-1"
      >
        {messages.length === 0 && (
          <p className="py-6 text-center text-base/6 text-zinc-500 dark:text-zinc-400">
            La conversación aparecerá aquí...
          </p>
        )}

        {messages.map((message) =>
          message.kind === 'system' ? (
            <p
              key={message.id}
              className="mx-auto max-w-[90%] rounded-full bg-zinc-100 dark:bg-zinc-800 px-4 py-1.5 text-center text-sm text-zinc-600 dark:text-zinc-300"
            >
              {message.content}
            </p>
          ) : (
            <div
              key={message.id}
              className={`flex gap-2 ${message.role === 'user' ? 'justify-end' : 'justify-start'} animate-in fade-in slide-in-from-bottom-2 duration-300`}
            >
              {/* Avatar del conserje (izquierda) */}
              {message.role === 'assistant' && (
                <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-purple-600 shadow-lg">
                  <CpuChipIcon className="size-4 text-white" />
                </div>
              )}

              {/* Burbuja de mensaje */}
              <div
                className={`max-w-[85%] rounded-2xl px-3 py-2 shadow-sm ${
                  message.role === 'user'
                    ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
                    : 'bg-gradient-to-br from-blue-600 to-blue-700 text-white'
                }`}
              >
                <p
                  className={`text-xs font-semibold uppercase tracking-wide mb-0.5 ${
                    message.role === 'user' ? 'text-zinc-500 dark:text-zinc-400' : 'text-blue-200'
                  }`}
                >
                  {message.role === 'user' ? 'Visitante' : 'Sofía'}
                </p>
                <p className="text-base leading-snug whitespace-pre-wrap wrap-break-word">{message.content}</p>
                <p
                  className={`text-[0.7rem] mt-1 font-mono ${
                    message.role === 'user' ? 'text-zinc-500 dark:text-zinc-400' : 'text-blue-200'
                  }`}
                >
                  {message.timestamp.toLocaleTimeString('es-CL', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </p>
              </div>

              {/* Avatar del usuario (derecha) */}
              {message.role === 'user' && (
                <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-zinc-600 to-zinc-700 dark:from-zinc-700 dark:to-zinc-800 shadow-lg">
                  <UserIcon className="size-4 text-white" />
                </div>
              )}
            </div>
          ),
        )}
      </div>
    </section>
  );
}
