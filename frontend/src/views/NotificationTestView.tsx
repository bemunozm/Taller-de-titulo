import { useState } from 'react'
import { Link } from 'react-router-dom'
import { sendTestNotification } from '@/api/NotificationsAPI'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { getUserFacingErrorMessage } from '@/helpers/httpErrors'
import { useIsLive } from '@/hooks/useNotifications'

type TestKind = 'info' | 'response'

const OPTIONS: Record<TestKind, { label: string; description: string; requiresAction: boolean }> = {
  info: {
    label: 'Enviar un aviso',
    description: 'Llega a tu lista como un aviso informativo y salta el aviso flotante.',
    requiresAction: false,
  },
  response: {
    label: 'Enviar un aviso que pide respuesta',
    description: 'Llega a "Esperan tu respuesta" y salta el pop-up. Vence a los 5 minutos si nadie lo resuelve.',
    requiresAction: true,
  },
}

/**
 * Prueba del centro de avisos: manda un aviso de prueba a la propia cuenta. La ruta exige el permiso
 * `notifications.create`; el servidor lo vuelve a exigir y limita los envíos (10 por minuto).
 */
export function NotificationTestView() {
  const isLive = useIsLive()
  const [sending, setSending] = useState<TestKind | null>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const send = async (kind: TestKind) => {
    setSending(kind)
    setResult(null)
    try {
      await sendTestNotification({ requiresAction: OPTIONS[kind].requiresAction })
      setResult({ ok: true, text: 'Listo, el aviso de prueba va en camino.' })
    } catch (error) {
      setResult({ ok: false, text: getUserFacingErrorMessage(error, 'No pudimos enviar el aviso de prueba.') })
    } finally {
      setSending(null)
    }
  }

  return (
    <div className="flex max-w-xl flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.01em] text-fg">Probar avisos</h1>
        <p className="text-sm text-fg-muted">Envíate un aviso de prueba para ver cómo llega.</p>
      </header>

      <div className="flex flex-col gap-3 rounded-[22px] border border-hairline bg-surface p-5 shadow-card">
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-fg">
          <span aria-hidden="true" className={isLive ? 'size-2.5 rounded-full bg-success' : 'size-2.5 rounded-full bg-danger'} />
          {isLive ? 'Conectado: los avisos te llegan en vivo.' : 'Sin conexión en vivo: los avisos se actualizan cada minuto.'}
        </p>
        {(Object.keys(OPTIONS) as TestKind[]).map((kind) => (
          <div key={kind} className="flex flex-col gap-2">
            <p className="text-sm text-fg-muted">{OPTIONS[kind].description}</p>
            <button
              type="button"
              className={kind === 'info' ? PRIMARY_BUTTON : SECONDARY_BUTTON}
              disabled={sending !== null}
              onClick={() => void send(kind)}
            >
              {sending === kind ? 'Enviando…' : OPTIONS[kind].label}
            </button>
          </div>
        ))}
        <div role="status" aria-live="polite">
          {result ? (
            <p className={result.ok ? 'text-sm font-semibold text-success' : 'text-sm font-semibold text-danger'}>{result.text}</p>
          ) : null}
        </div>
      </div>

      <Link to="/notifications" className={`${SECONDARY_BUTTON} self-start`}>
        Ver mis avisos
      </Link>
    </div>
  )
}
