import { useState } from 'react'
import * as Headless from '@headlessui/react'
import { ArrowRightEndOnRectangleIcon, TruckIcon } from '@heroicons/react/24/outline'
import type { ManualOpenType } from '@/api/AccessAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { HoldButton } from '@/components/ui/HoldButton'
import { CONDOMINIUM_HINT_ID, MANUAL_OPEN_TARGETS, useManualOpen } from '@/hooks/useManualOpen'

interface OpenAccessSheetProps {
  open: boolean
  onClose: () => void
}

const TARGET_ICONS = {
  vehicular: TruckIcon,
  pedestrian: ArrowRightEndOnRectangleIcon,
} as const

const TARGET_ORDER: ReadonlyArray<ManualOpenType> = ['vehicular', 'pedestrian']

/**
 * "Abrir acceso": en celular, hoja inferior; desde `lg`, panel compacto bajo el
 * botón Abrir de la barra superior. Cada apertura exige mantener presionado.
 */
export function OpenAccessSheet({ open, onClose }: OpenAccessSheetProps) {
  const manual = useManualOpen()
  const [lastType, setLastType] = useState<ManualOpenType | null>(null)

  if (!manual.canOpen) return null

  const buttonsDisabled = manual.needsCondominium
  const describedBy = manual.needsCondominium ? CONDOMINIUM_HINT_ID : undefined

  const handleConfirm = (type: ManualOpenType) => {
    setLastType(type)
    manual.open(type)
  }

  const busyTextFor = (type: ManualOpenType): string => {
    if (manual.pendingType === type) return 'Enviando…'
    if (manual.cooldown && lastType === type) {
      return manual.outcome === 'not-delivered'
        ? 'Módulo no conectado. Espera un momento…'
        : 'Orden enviada. Espera un momento…'
    }
    return 'Espera un momento…'
  }

  const statusFor = (type: ManualOpenType): string => {
    if (lastType !== type) return ''
    if (manual.pendingType === type) return 'Enviando orden'
    if (manual.outcome === 'delivered') return 'Orden enviada'
    if (manual.outcome === 'not-delivered') return 'El módulo no está conectado'
    return ''
  }

  const registeredNote = 'La apertura queda registrada a tu nombre.'

  return (
    <Headless.Dialog open={open} onClose={onClose} className="relative z-50">
      <Headless.DialogBackdrop
        transition
        className="fixed inset-0 bg-black/55 transition duration-250 ease-(--ease-out) data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none"
      />
      <Headless.DialogPanel
        transition
        className="fixed inset-x-0 bottom-0 flex max-h-[90svh] flex-col gap-3 overflow-y-auto rounded-t-[22px] bg-bg px-4 pt-2.5 pb-[max(1.75rem,env(safe-area-inset-bottom))] shadow-2xl transition duration-250 ease-(--ease-out) data-closed:translate-y-6 data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none lg:inset-x-auto lg:top-16 lg:right-8 lg:bottom-auto lg:w-96 lg:rounded-2xl lg:border lg:border-border lg:px-4 lg:pt-4 lg:pb-4 lg:data-closed:-translate-y-2"
      >
        <span aria-hidden="true" className="h-1 w-10 shrink-0 self-center rounded-full bg-border lg:hidden" />

        <div className="flex flex-col gap-1 px-0.5">
          <Headless.DialogTitle className="text-lg font-semibold text-fg">Abrir acceso</Headless.DialogTitle>
          <Headless.Description className="text-sm text-fg-muted">
            {manual.isSuperAdmin && manual.selectedCondominium
              ? `${manual.selectedCondominium.name}. ${registeredNote}`
              : registeredNote}
          </Headless.Description>
        </div>

        {manual.isSuperAdmin && (
          <div className="space-y-2">
            <CondominiumSelect
              label="Condominio"
              value={manual.selectedCondominium?.id ?? ''}
              onChange={(event) => manual.selectCondominium(event.target.value)}
              disabled={manual.busy}
            />
            {manual.isCondominiumsError && (
              <button
                type="button"
                onClick={manual.refetchCondominiums}
                className="min-h-11 rounded-lg px-3 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Reintentar
              </button>
            )}
            {manual.condominiumHint && (
              <p id={CONDOMINIUM_HINT_ID} className="text-sm text-fg-muted">
                {manual.condominiumHint}
              </p>
            )}
          </div>
        )}

        {TARGET_ORDER.map((type) => (
          <HoldButton
            key={type}
            label={MANUAL_OPEN_TARGETS[type].label}
            icon={TARGET_ICONS[type]}
            disabled={buttonsDisabled}
            busy={manual.busy}
            busyText={busyTextFor(type)}
            statusMessage={statusFor(type)}
            aria-describedby={describedBy}
            onConfirm={() => handleConfirm(type)}
          />
        ))}

        <button
          type="button"
          onClick={onClose}
          className="h-12 shrink-0 rounded-xl text-[15px] font-semibold text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          Cancelar
        </button>
      </Headless.DialogPanel>
    </Headless.Dialog>
  )
}
