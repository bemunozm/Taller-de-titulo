import { useState } from 'react'
import { ArrowRightEndOnRectangleIcon, TruckIcon } from '@heroicons/react/24/outline'
import type { ManualOpenType } from '@/api/AccessAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { GateSafetyConfirmDialog } from '@/components/GateSafetyConfirmDialog'
import { GateSafetyNotice } from '@/components/GateSafetyNotice'
import { BottomSheet, BottomSheetBody, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { HoldButton } from '@/components/ui/HoldButton'
import { CONDOMINIUM_HINT_ID, MANUAL_OPEN_TARGETS, useManualOpen } from '@/hooks/useManualOpen'
import { useManualOpenGuard } from '@/hooks/useManualOpenGuard'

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
 * "Abrir acceso": en celular, hoja inferior (se cierra deslizándola hacia abajo);
 * desde `lg`, panel compacto bajo el botón Abrir de la barra superior.
 * Cada apertura exige mantener presionado.
 */
export function OpenAccessSheet({ open, onClose }: OpenAccessSheetProps) {
  const manual = useManualOpen()
  const [lastType, setLastType] = useState<ManualOpenType | null>(null)
  const guard = useManualOpenGuard({
    visible: open,
    enabled: manual.canOpen && !manual.isSuperAdmin,
    onOpen: (type) => {
      setLastType(type)
      manual.open(type)
    },
  })

  if (!manual.canOpen) return null

  const buttonsDisabled = manual.needsCondominium
  const describedBy = manual.needsCondominium ? CONDOMINIUM_HINT_ID : undefined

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
    <BottomSheet open={open} onClose={onClose} size="sm" desktopPlacement="top-right">
      <BottomSheetHeader
        title="Abrir acceso"
        showClose={false}
        description={
          manual.isSuperAdmin && manual.selectedCondominium
            ? `${manual.selectedCondominium.name}. ${registeredNote}`
            : registeredNote
        }
      />

      <BottomSheetBody safeArea className="flex flex-col gap-3">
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

        <GateSafetyNotice status={guard.status} />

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
            onConfirm={() => guard.requestOpen(type)}
          />
        ))}

        <button
          type="button"
          onClick={onClose}
          className="h-12 shrink-0 rounded-xl text-[15px] font-semibold text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          Cancelar
        </button>
      </BottomSheetBody>

      <GateSafetyConfirmDialog open={guard.confirming} onConfirm={guard.confirm} onCancel={guard.cancel} />
    </BottomSheet>
  )
}
