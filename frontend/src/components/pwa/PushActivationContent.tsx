import { useState } from 'react'
import { Link } from 'react-router-dom'
import { BellAlertIcon, CheckIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { PushSupportReason } from '@/helpers/pushPlatform'
import { usePushDeviceActions } from '@/hooks/usePushDeviceActions'
import type { PushChannel } from '@/hooks/usePushChannel'
import { DEVICES_ROUTE, PREFERENCES_ROUTE } from '@/helpers/notificationSettingsRoutes'
import { IosInstallSteps } from './IosInstallSteps'

/** Los textos que Vigilia manda con la app cerrada (los mismos que ve la persona en el teléfono). */
const EXAMPLES: ReadonlyArray<{ title: string; text: string }> = [
  { title: 'Hay una visita esperando en la portería', text: 'Abre Vigilia para responder.' },
  { title: 'Llegó una visita', text: 'Abre Vigilia para ver quién llegó.' },
  { title: 'Hubo un cambio en tu cuenta', text: 'Abre Vigilia para verlo.' },
]

const UNSUPPORTED_TEXT: Readonly<Record<PushSupportReason, string>> = {
  'ios-needs-install': 'Agrega Vigilia a la pantalla de inicio para recibir avisos.',
  'ios-too-old': 'Para recibir avisos con Vigilia cerrada necesitas iOS 16.4 o más nuevo.',
  'insecure-context': 'Este equipo abrió Vigilia sin conexión segura, por eso no puede recibir avisos con Vigilia cerrada.',
  'no-browser-support':
    'Este navegador no puede mostrar avisos con Vigilia cerrada. Prueba con otro navegador o instala Vigilia.',
}

interface PushActivationContentProps {
  channel: PushChannel
  /** `sheet` suma los ejemplos de lo que llegará; `card` es la versión compacta. */
  variant: 'card' | 'sheet'
  /** "Ahora no" (invitación) o "Seguir sin avisos" (bloqueado). Sin esto, no se muestra. */
  onSkip?: () => void
  /** "Listo" tras activar. */
  onFinish?: () => void
}

/** Todo el recorrido de activación: invitación, permiso, confirmación y los casos que no se pueden. */
export function PushActivationContent({ channel, variant, onSkip, onFinish }: PushActivationContentProps) {
  if (channel.activation.phase === 'done') return <ActivatedConfirmation channel={channel} onFinish={onFinish} />

  switch (channel.status) {
    case 'loading':
      return (
        <div role="status" aria-busy="true">
          <span className="sr-only">Revisando los avisos con Vigilia cerrada</span>
          <div aria-hidden="true" className="h-11 w-48 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
        </div>
      )
    case 'unavailable':
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-fg-muted">Revisa tu conexión e inténtalo de nuevo.</p>
          <button type="button" className={SECONDARY_BUTTON} onClick={channel.retryConfig}>
            Reintentar
          </button>
        </div>
      )
    case 'unsupported':
      return (
        <p className="text-sm text-fg-muted">
          {channel.support.status === 'unsupported' ? UNSUPPORTED_TEXT[channel.support.reason] : UNSUPPORTED_TEXT['no-browser-support']}
        </p>
      )
    case 'ios-install':
      return (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-fg-muted">Son tres toques y se hace una sola vez.</p>
          <IosInstallSteps />
          {onSkip ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={onSkip}>
              Ahora no
            </button>
          ) : null}
        </div>
      )
    case 'blocked':
      return <BlockedGuide channel={channel} onSkip={onSkip} />
    case 'active':
      return <ActiveSummary channel={channel} />
    case 'ready':
      return <ReadyInvitation channel={channel} variant={variant} onSkip={onSkip} />
    default:
      return null
  }
}

function ReadyInvitation({
  channel,
  variant,
  onSkip,
}: {
  channel: PushChannel
  variant: 'card' | 'sheet'
  onSkip?: () => void
}) {
  const { activation } = channel
  const working = activation.phase === 'working'
  const failed = activation.phase === 'error'

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">
        Te avisamos en este equipo apenas pase algo que te importa.
        {variant === 'sheet' ? ' Por ejemplo:' : ''}
      </p>

      {variant === 'sheet' ? (
        <ul className="flex flex-col gap-2">
          {EXAMPLES.map((example) => (
            <li key={example.title} className="flex items-center gap-3 rounded-2xl bg-surface-2 px-3 py-2.5">
              <img src="/icons/pwa-192.png" alt="" width={32} height={32} className="size-8 shrink-0 rounded-lg" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-fg">{example.title}</p>
                <p className="text-[13px] text-fg-muted">{example.text}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {failed ? (
        <p role="alert" className="rounded-xl border border-danger/40 px-3.5 py-2.5 text-sm font-medium text-danger">
          {activation.message ?? 'No pudimos activar los avisos en este equipo.'}
        </p>
      ) : null}
      {activation.phase === 'dismissed' ? (
        <p role="status" className="text-sm text-fg-muted">
          {activation.message}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          color="brand"
          className={BRAND_BUTTON_FIT}
          disabled={working}
          aria-busy={working || undefined}
          onClick={() => {
            // Directo desde el clic: el permiso del sistema debe pedirse dentro del gesto (iOS lo exige).
            void channel.activate()
          }}
        >
          {working ? 'Activando…' : failed ? 'Reintentar' : 'Activar avisos'}
        </Button>
        {onSkip ? (
          <button type="button" className={SECONDARY_BUTTON} onClick={onSkip}>
            Ahora no
          </button>
        ) : null}
      </div>
      {variant === 'sheet' ? (
        <p className="text-center text-[13px] text-fg-muted">Puedes cambiarlo cuando quieras en Mi perfil.</p>
      ) : null}
    </div>
  )
}

function BlockedGuide({ channel, onSkip }: { channel: PushChannel; onSkip?: () => void }) {
  const [checked, setChecked] = useState(false)
  const [checking, setChecking] = useState(false)
  const isIos = channel.platform === 'ios'

  const steps = isIos
    ? [
        { title: 'Abre los Ajustes del iPhone', text: 'Toca Notificaciones y busca Vigilia en la lista.' },
        { title: 'Activa “Permitir notificaciones”', text: 'Son los avisos de Vigilia.' },
        { title: 'Vuelve a Vigilia', text: 'Toca “Ya los permití” y los activamos.' },
      ]
    : [
        { title: 'Abre los ajustes del sitio', text: 'Toca el candado o el icono de ajustes que está junto a la dirección.' },
        { title: 'Entra a Permisos', text: 'Busca “Notificaciones” o “Avisos”.' },
        { title: 'Elige Permitir y vuelve a Vigilia', text: 'Toca “Ya los permití” y los activamos.' },
      ]

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">
        Para recibirlos hay que permitirlos en los ajustes del {isIos ? 'teléfono' : 'navegador'}. Vigilia no puede
        hacerlo por ti.
      </p>
      <ol className="flex flex-col gap-3">
        {steps.map((step, index) => (
          <li key={step.title} className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-selected text-sm font-bold text-accent"
            >
              {index + 1}
            </span>
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-fg">
                <span className="sr-only">Paso {index + 1}: </span>
                {step.title}
              </p>
              <p className="text-[13px] text-fg-muted">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
      {checked && channel.status === 'blocked' ? (
        <p role="status" className="text-sm font-medium text-warning">
          Todavía están bloqueados. Cámbialo en los ajustes y vuelve a intentarlo.
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          color="brand"
          className={BRAND_BUTTON_FIT}
          disabled={checking}
          onClick={() => {
            setChecking(true)
            void channel.recheck().finally(() => {
              setChecking(false)
              setChecked(true)
            })
          }}
        >
          Ya los permití
        </Button>
        {onSkip ? (
          <button type="button" className={SECONDARY_BUTTON} onClick={onSkip}>
            Seguir sin avisos
          </button>
        ) : null}
      </div>
      {onSkip ? (
        <p className="text-center text-[13px] text-fg-muted">Mientras tanto verás los avisos al abrir Vigilia.</p>
      ) : null}
    </div>
  )
}

function TestButton({ channel }: { channel: PushChannel }) {
  const actions = usePushDeviceActions()
  const device = channel.activation.device ?? channel.thisDevice
  if (!device) return null
  const feedback = actions.testFeedback?.deviceId === device.id ? actions.testFeedback : null
  const sending = feedback?.status === 'sending'

  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        color="brand"
        className={BRAND_BUTTON_FIT}
        disabled={sending}
        onClick={() => actions.sendTest(device)}
      >
        <BellAlertIcon data-slot="icon" aria-hidden="true" />
        {sending ? 'Enviando…' : 'Enviar un aviso de prueba'}
      </Button>
      <p
        role={feedback?.status === 'error' ? 'alert' : 'status'}
        className={feedback?.status === 'error' ? 'text-sm font-medium text-danger' : 'text-sm text-fg-muted'}
      >
        {feedback?.message ?? ''}
      </p>
    </div>
  )
}

function ActivatedConfirmation({ channel, onFinish }: { channel: PushChannel; onFinish?: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-full bg-success text-surface">
        <CheckIcon className="size-7" />
      </span>
      <p className="text-sm text-fg-muted">
        Mándate uno de prueba para ver cómo se ve. Llega aunque cierres Vigilia.
      </p>
      <TestButton channel={channel} />
      {onFinish ? (
        <button type="button" className={SECONDARY_BUTTON} onClick={onFinish}>
          Listo
        </button>
      ) : null}
      <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] text-fg-muted">
        Puedes elegir qué te avisan en{' '}
        <Link to={PREFERENCES_ROUTE} onClick={onFinish} className="font-semibold text-accent underline-offset-2 hover:underline">
          Qué me avisan
        </Link>
        .
      </p>
    </div>
  )
}

function ActiveSummary({ channel }: { channel: PushChannel }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg-muted">Te avisamos aquí aunque tengas Vigilia cerrada.</p>
      <TestButton channel={channel} />
      <Link to={DEVICES_ROUTE} className="text-sm font-semibold text-accent underline-offset-2 hover:underline">
        Dónde recibo avisos
      </Link>
    </div>
  )
}
