import { ExclamationTriangleIcon, InformationCircleIcon, LockClosedIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

interface SheetLayoutProps {
  title: string
  description: string
  /** Imagen y herramientas de dibujo: a la izquierda en PC, arriba y fija en celular. */
  editor: ReactNode
  /** Ajustes: a la derecha en PC y debajo en celular, con scroll propio. */
  controls: ReactNode
  footer: ReactNode
  /** Confirmaciones sobre la hoja (salir sin guardar, restablecer). */
  overlay?: ReactNode
}

/**
 * Armazón común de las hojas de configuración. PC: editor a la izquierda, ajustes a la derecha con
 * scroll propio y pie fijo. Celular (pantalla completa): imagen arriba fija, ajustes debajo con scroll
 * y pie fijo.
 */
export function SheetLayout({ title, description, editor, controls, footer, overlay }: SheetLayoutProps) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <BottomSheetHeader title={title} description={description} />
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:gap-7">
        <div className="shrink-0 lg:w-[56%] lg:overflow-y-auto lg:pl-7 lg:pb-4">{editor}</div>
        <BottomSheetBody className="pt-4 lg:min-w-0 lg:flex-1 lg:pt-0 lg:pl-0">{controls}</BottomSheetBody>
      </div>
      <BottomSheetFooter>{footer}</BottomSheetFooter>
      {overlay}
    </div>
  )
}

interface ConfirmOverlayProps {
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
  /** `danger`: el botón de confirmar es rojo (acción que borra). */
  tone?: 'neutral' | 'danger'
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Pregunta sobre la hoja misma (sin abrir otro diálogo encima). El foco parte en la opción segura
 * (cancelar) y Escape también la cancela.
 */
export function ConfirmOverlay({
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'neutral',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmOverlayProps) {
  const titleId = useId()
  const descriptionId = useId()
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  return (
    <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/50 p-4 lg:items-center">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="flex w-full max-w-sm flex-col gap-4 rounded-[18px] border border-border bg-surface p-5 shadow-2xl"
      >
        <div className="flex flex-col gap-1.5">
          <h2 id={titleId} className="text-base font-semibold text-fg">
            {title}
          </h2>
          <p id={descriptionId} className="text-sm text-fg-muted">
            {description}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={clsx(
              'inline-flex min-h-11 flex-1 items-center justify-center rounded-xl px-4 text-sm font-semibold transition-[background-color,opacity,scale] duration-150 ease-(--ease-out) active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              tone === 'danger'
                ? 'bg-danger text-surface pointer-fine:hover:opacity-90'
                : 'bg-brand text-brand-fg pointer-fine:hover:bg-brand-hover active:bg-brand-active',
            )}
          >
            {confirmLabel}
          </button>
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={onCancel}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                onCancel()
              }
            }}
            className={clsx(SECONDARY_BUTTON, 'flex-1')}
          >
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

interface NoticeProps {
  tone: 'warning' | 'info'
  children: ReactNode
  role?: 'note' | 'status' | 'alert'
  className?: string
}

/** Aviso corto dentro de una sección: ámbar (advertencia) o gris (información). */
export function Notice({ tone, children, role = 'note', className }: NoticeProps) {
  const Icon = tone === 'warning' ? ExclamationTriangleIcon : InformationCircleIcon
  return (
    <p
      role={role}
      className={clsx(
        'flex items-start gap-2 rounded-xl px-3 py-2.5 text-[13px] leading-snug',
        tone === 'warning' ? 'bg-warning/12 text-warning' : 'bg-surface-2 text-fg-muted',
        className,
      )}
    >
      <Icon aria-hidden="true" className="mt-px size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  )
}

/** Aviso de solo lectura al tope de los ajustes. */
export function ReadOnlyBanner({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2.5 rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] leading-snug text-fg-muted">
      <LockClosedIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
      <span>{children}</span>
    </p>
  )
}

/** Título de una sección de ajustes. */
export function SectionHeading({ id, children, aside }: { id?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h3 id={id} className="text-sm font-semibold text-fg">
        {children}
      </h3>
      {aside}
    </div>
  )
}

interface SheetFooterBarProps {
  canEdit: boolean
  dirty: boolean
  saving: boolean
  busy: boolean
  /** Error de guardado (o de revisión): a la vista, sobre los botones. */
  alert?: ReactNode
  /** Texto fijo a la izquierda en PC (p. ej. cuánto tarda en aplicarse). */
  note?: string
  onSave: () => void
  onCancel: () => void
  /** Si no viene, no hay "Restablecer". */
  onReset?: () => void
  saveLabel?: string
}

/**
 * Pie fijo: Restablecer a la izquierda, "Cambios sin guardar", Cancelar y Guardar. En celular los dos
 * botones ocupan todo el ancho y lo demás sube a una fila encima.
 */
export function SheetFooterBar({ canEdit, dirty, saving, busy, alert, note, onSave, onCancel, onReset, saveLabel = 'Guardar' }: SheetFooterBarProps) {
  return (
    <div className="flex flex-col gap-3">
      {alert}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
        {canEdit && onReset ? (
          <button
            type="button"
            disabled={busy}
            onClick={onReset}
            className="inline-flex min-h-11 items-center rounded-xl px-2 text-sm font-semibold text-danger transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            Restablecer
          </button>
        ) : null}
        {note ? <span className="hidden text-[13px] text-fg-muted lg:inline">{note}</span> : null}
        <span className="ml-auto flex items-center">
          {canEdit && dirty ? (
            <span role="status" className="inline-flex items-center gap-2 text-[13px] font-medium text-warning">
              <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
              Cambios sin guardar
            </span>
          ) : (
            <span role="status" className="sr-only" />
          )}
        </span>
        <div className="flex w-full gap-2 lg:w-auto">
          <button type="button" disabled={saving} onClick={onCancel} className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')}>
            {canEdit ? 'Cancelar' : 'Cerrar'}
          </button>
          {canEdit ? (
            <button
              type="button"
              disabled={busy}
              onClick={onSave}
              className={clsx(
                'inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-brand px-5 text-sm font-semibold whitespace-nowrap text-brand-fg lg:flex-none',
                'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] pointer-fine:hover:bg-brand-hover active:bg-brand-active',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100',
              )}
            >
              {saving ? 'Guardando…' : saveLabel}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** Mensaje de error del pie (guardado fallido, revisión pendiente, guardado a medias). */
export function FooterAlert({ title, children, tone = 'danger' }: { title: string; children?: ReactNode; tone?: 'danger' | 'warning' }) {
  return (
    <div
      role="alert"
      className={clsx(
        'flex flex-col gap-0.5 rounded-xl px-3.5 py-2.5 text-[13px] leading-snug',
        tone === 'danger' ? 'bg-danger/12 text-danger' : 'bg-warning/12 text-warning',
      )}
    >
      <p className="font-semibold">{title}</p>
      {children ? <p>{children}</p> : null}
    </div>
  )
}
