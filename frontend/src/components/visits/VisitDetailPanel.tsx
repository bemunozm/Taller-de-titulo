import * as Headless from '@headlessui/react'
import {
  ArrowDownTrayIcon,
  ArrowLeftEndOnRectangleIcon,
  ArrowRightEndOnRectangleIcon,
  LockClosedIcon,
  ShareIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { formatClock, formatDayAndClock, formatUnitLabel, getStaffRowAction, getVisitPassFacts } from '@/helpers/visitsView'
import { canCancelVisit, canDeleteVisit, canEditVisit, canShowVisitQr, getVisitQrAbsence, type VisitQrAbsence } from '@/helpers/visitStatus'
import type { VisitCheckKind } from '@/hooks/useVisitCheck'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import { useVisitQrActions } from '@/hooks/useVisitQrActions'
import type { Visit } from '@/types/index'
import { PASS_MUTED_TEXT_CLASS, VisitPass } from './VisitPass'
import { PassShortCode } from './PassShortCode'
import { VisitQr } from './VisitQr'
import { BRAND_BUTTON_FIT, DANGER_TEXT_BUTTON, SECONDARY_BUTTON } from './visitButtonStyles'

interface DetailActions {
  now: Date
  busy: boolean
  onClose: () => void
  onCheck: (kind: VisitCheckKind, visit: Visit) => void
  onEdit: (visit: Visit) => void
  onCancel: (visit: Visit) => void
  onDelete: (visit: Visit) => void
}

interface VisitDetailPanelProps extends DetailActions {
  /** Visita seleccionada; `null` deja el estado vacío para que la agenda no cambie de ancho. */
  visit: Visit | null
}

/** Columna de detalle junto a la agenda (escritorio). */
export function VisitDetailPanel({ visit, ...actions }: VisitDetailPanelProps) {
  if (!visit) {
    return (
      <div className="flex min-h-[220px] flex-col items-center justify-center rounded-[18px] border border-dashed border-border p-6 text-center">
        <p className="text-sm text-fg-muted">Elige una visita para ver su detalle</p>
      </div>
    )
  }
  return <VisitDetailContent key={visit.id} visit={visit} {...actions} />
}

interface VisitDetailSheetProps extends DetailActions {
  /** Visita a mostrar; `null` cierra la hoja. */
  visit: Visit | null
}

/** Detalle como hoja inferior (celular). */
export function VisitDetailSheet({ visit, ...actions }: VisitDetailSheetProps) {
  // La última visita se conserva mientras la hoja se cierra.
  const [shown, setShown] = useState(visit)
  if (visit && visit !== shown) setShown(visit)

  return (
    <Headless.Dialog open={visit !== null} onClose={actions.onClose} className="relative z-50">
      <Headless.DialogBackdrop
        transition
        className="fixed inset-0 bg-black/55 transition duration-250 ease-(--ease-out) data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none"
      />
      <Headless.DialogPanel
        transition
        className="fixed inset-x-0 bottom-0 flex max-h-[92svh] flex-col gap-3.5 overflow-y-auto rounded-t-3xl bg-bg px-4 pt-2.5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl transition duration-250 ease-(--ease-out) data-closed:translate-y-6 data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none"
      >
        <Headless.DialogTitle className="sr-only">Detalle de {shown?.visitorName ?? 'la visita'}</Headless.DialogTitle>
        <span aria-hidden="true" className="h-1 w-10 shrink-0 self-center rounded-full bg-border" />
        {shown ? <VisitDetailContent key={shown.id} visit={shown} {...actions} /> : null}
      </Headless.DialogPanel>
    </Headless.Dialog>
  )
}

interface VisitDetailContentProps extends DetailActions {
  visit: Visit
}

function VisitDetailContent({ visit, now, busy, onClose, onCheck, onEdit, onCancel, onDelete }: VisitDetailContentProps) {
  const { canUpdate, canDelete, canCheckIn, canCheckOut } = useVisitPermissions()
  const facts = getVisitPassFacts(visit, now)
  const hasQr = canShowVisitQr(visit)
  const { qrRef, isBusy, download, share } = useVisitQrActions({
    filename: `visita-${visit.id.slice(0, 8)}`,
    shareText: `Pase de visita para ${visit.visitorName}. Muéstralo en la entrada.`,
    shortCode: visit.shortCode,
  })

  const action = getStaffRowAction(visit, now)
  const canEdit = canUpdate && canEditVisit(facts.status)
  const canCancel = canUpdate && canCancelVisit(facts.status)
  const canRemove = canDelete && canDeleteVisit(visit, now)
  const qrAbsence = getVisitQrAbsence(visit, now)
  const unit = formatUnitLabel(visit.family?.unit)

  const details: Array<[string, ReactNode]> = []
  if (unit || visit.host?.name) {
    details.push([
      'Va a',
      <>
        {unit ? <b className="font-semibold">{unit}</b> : null}
        {unit && visit.host?.name ? ', ' : null}
        {visit.host?.name}
      </>,
    ])
  }
  if (visit.visitorRut) details.push(['RUT', visit.visitorRut])
  if (visit.visitorPhone) details.push(['Teléfono', visit.visitorPhone])
  if (visit.reason) details.push(['Motivo', visit.reason])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar detalle"
          className="flex size-11 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none"
        >
          <XMarkIcon aria-hidden="true" className="size-5" />
        </button>
      </div>

      <VisitPass
        size="detail"
        name={visit.visitorName}
        status={facts.status}
        when={facts.when}
        how={facts.how}
        uses={facts.uses}
        usesLabel={facts.usesLabel}
        footer={
          hasQr ? (
            <div className="flex flex-col items-center gap-3">
              <VisitQr ref={qrRef} value={visit.qrCode} size={160} className="rounded-2xl" />
              {visit.shortCode ? <PassShortCode code={visit.shortCode} /> : null}
              <div className="flex w-full gap-2.5">
                <Button
                  color="brand"
                  className={`${BRAND_BUTTON_FIT} flex-1`}
                  disabled={isBusy}
                  onClick={() => void share()}
                >
                  <ShareIcon aria-hidden="true" className="size-[18px]" />
                  Compartir código
                </Button>
                <button
                  type="button"
                  aria-label="Guardar como imagen"
                  className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/13 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-white/20 disabled:opacity-50"
                  disabled={isBusy}
                  onClick={() => void download()}
                >
                  <ArrowDownTrayIcon aria-hidden="true" className="size-5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/13"
              >
                <LockClosedIcon className="size-5" />
              </span>
              <p className={clsx('text-[13px]', PASS_MUTED_TEXT_CLASS)}>{QR_ABSENCE_TEXT[qrAbsence ?? 'no-longer-valid']}</p>
            </div>
          )
        }
      />

      <div className="flex flex-col gap-[18px] rounded-[18px] border border-hairline bg-surface p-5 shadow-card">
        {details.length > 0 ? (
          <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2.5 text-sm">
            {details.map(([term, value]) => (
              <div key={term} className="contents">
                <dt className="text-fg-muted">{term}</dt>
                <dd className="min-w-0 break-words text-fg">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        <div className="flex flex-col gap-2.5">
          <h3 className="text-xs font-semibold tracking-[0.06em] text-fg-muted">ACTIVIDAD</h3>
          <ol className="flex flex-col gap-2.5">
            <ActivityItem done>
              Invitación creada
              <small className="block text-xs text-fg-muted">{formatDayAndClock(visit.createdAt, now)}</small>
            </ActivityItem>
            {visit.entryTime ? (
              <ActivityItem done>Entró a las {formatClock(visit.entryTime)}</ActivityItem>
            ) : (
              <ActivityItem>
                <span className="text-fg-muted">{pendingActivityText(facts.status)}</span>
              </ActivityItem>
            )}
            {visit.exitTime ? <ActivityItem done>Salió a las {formatClock(visit.exitTime)}</ActivityItem> : null}
          </ol>
        </div>

        <div className="flex flex-col gap-2.5">
          {action.kind === 'check-in' && canCheckIn ? (
            <ConfirmInlineButton
              variant="brand"
              icon={ArrowRightEndOnRectangleIcon}
              confirmLabel="Confirmar entrada"
              busy={busy}
              busyLabel="Registrando…"
              className="min-h-12 w-full text-sm"
              onConfirm={() => onCheck('check-in', visit)}
            >
              Registrar entrada
            </ConfirmInlineButton>
          ) : null}
          {action.kind === 'check-out' && canCheckOut ? (
            <ConfirmInlineButton
              variant="brand"
              icon={ArrowLeftEndOnRectangleIcon}
              confirmLabel="Confirmar salida"
              busy={busy}
              busyLabel="Registrando…"
              className="min-h-12 w-full text-sm"
              onConfirm={() => onCheck('check-out', visit)}
            >
              Registrar salida
            </ConfirmInlineButton>
          ) : null}
          {action.kind === 'not-yet' ? (
            <p className="text-sm text-fg-muted">Válida desde las {formatClock(action.from)}</p>
          ) : null}

          {canEdit || canCancel || canRemove ? (
            <div className="flex flex-wrap gap-2.5">
              {canEdit ? (
                <button type="button" className={`${SECONDARY_BUTTON} flex-1`} onClick={() => onEdit(visit)}>
                  Editar
                </button>
              ) : null}
              {canCancel ? (
                <button type="button" className={`${DANGER_TEXT_BUTTON} flex-1`} onClick={() => onCancel(visit)}>
                  Cancelar visita
                </button>
              ) : null}
              {canRemove ? (
                <button type="button" className={`${DANGER_TEXT_BUTTON} flex-1`} onClick={() => onDelete(visit)}>
                  Eliminar
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

const QR_ABSENCE_TEXT: Record<VisitQrAbsence, string> = {
  withheld:
    'El código lo tienen solo el anfitrión y su familia. Regístrala a mano o escanea el código del visitante.',
  'awaiting-approval': 'El código se genera cuando el residente aprueba la visita.',
  'no-longer-valid': 'Esta visita ya no tiene un código vigente.',
}

function pendingActivityText(status: string): string {
  switch (status) {
    case 'cancelled':
      return 'Cancelada antes de ingresar'
    case 'denied':
      return 'Rechazada'
    case 'expired':
      return 'Venció sin ingresar'
    case 'awaiting_approval':
      return 'Esperando la respuesta del residente'
    default:
      return 'Aún no ingresa'
  }
}

interface ActivityItemProps {
  done?: boolean
  children: ReactNode
}

function ActivityItem({ done = false, children }: ActivityItemProps) {
  return (
    <li className="flex gap-3 text-sm text-fg">
      <span
        aria-hidden="true"
        className={clsx('mt-1 size-2.5 shrink-0 rounded-full border-2 border-accent', done && 'bg-accent')}
      />
      <span>{children}</span>
    </li>
  )
}
