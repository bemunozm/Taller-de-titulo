import { useState } from 'react'
import { ArrowRightEndOnRectangleIcon, TruckIcon } from '@heroicons/react/24/outline'
import type { ManualOpenType } from '@/api/AccessAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { GateSafetyConfirmDialog } from '@/components/GateSafetyConfirmDialog'
import { GateSafetyNotice } from '@/components/GateSafetyNotice'
import { Button } from '@/components/ui/Button'
import { HoldButton } from '@/components/ui/HoldButton'
import { CONDOMINIUM_HINT_ID, useManualOpen } from '@/hooks/useManualOpen'
import { useManualOpenGuard } from '@/hooks/useManualOpenGuard'

const TARGETS: Record<ManualOpenType, { button: string; icon: typeof TruckIcon }> = {
  pedestrian: { button: 'Abrir puerta peatonal', icon: ArrowRightEndOnRectangleIcon },
  vehicular: { button: 'Abrir portón', icon: TruckIcon },
}

const ORDER: ReadonlyArray<ManualOpenType> = ['pedestrian', 'vehicular']

export function ManualOpenCard() {
  const manual = useManualOpen()
  const [lastType, setLastType] = useState<ManualOpenType | null>(null)
  const guard = useManualOpenGuard({
    visible: true,
    enabled: manual.canOpen && !manual.isSuperAdmin,
    onOpen: (type) => {
      setLastType(type)
      manual.open(type)
    },
  })

  if (!manual.canOpen) return null

  const buttonsDisabled = manual.needsCondominium
  const describedBy = manual.needsCondominium ? CONDOMINIUM_HINT_ID : undefined

  const statusFor = (type: ManualOpenType): string => {
    if (lastType !== type) return ''
    if (manual.pendingType === type) return 'Enviando orden'
    if (manual.outcome === 'delivered') return 'Orden enviada'
    if (manual.outcome === 'not-delivered') return 'El módulo no está conectado'
    return ''
  }

  return (
    <section aria-labelledby="manual-open-title" className="rounded-lg border border-border bg-surface p-4 sm:p-6">
      <h3 id="manual-open-title" className="mb-4 text-lg font-semibold text-fg">
        Apertura manual
      </h3>

      {manual.isSuperAdmin && (
        <div className="mb-4 space-y-2">
          <CondominiumSelect
            label="Condominio"
            value={manual.selectedCondominium?.id ?? ''}
            onChange={(event) => manual.selectCondominium(event.target.value)}
            disabled={manual.busy}
          />
          {manual.isCondominiumsError && (
            <Button plain className="min-h-11 sm:min-h-0" onClick={manual.refetchCondominiums}>
              Reintentar
            </Button>
          )}
          {manual.condominiumHint && (
            <p id={CONDOMINIUM_HINT_ID} className="text-sm text-fg-muted">
              {manual.condominiumHint}
            </p>
          )}
        </div>
      )}

      {guard.status !== 'clear' && guard.status !== 'not-configured' && (
        <div className="mb-4">
          <GateSafetyNotice status={guard.status} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {ORDER.map((type) => (
          <HoldButton
            key={type}
            label={TARGETS[type].button}
            icon={TARGETS[type].icon}
            disabled={buttonsDisabled}
            busy={manual.busy}
            busyText={manual.pendingType === type ? 'Enviando…' : 'Espera un momento…'}
            statusMessage={statusFor(type)}
            aria-describedby={describedBy}
            onConfirm={() => guard.requestOpen(type)}
          />
        ))}
      </div>

      <GateSafetyConfirmDialog open={guard.confirming} onConfirm={guard.confirm} onCancel={guard.cancel} />
    </section>
  )
}
