import { useState } from 'react'
import type { GateSafetyStatus } from '@/api/GateSafetyAPI'
import type { ManualOpenType } from '@/api/AccessAPI'
import { useGateSafetyStatus } from '@/hooks/useGateSafetyStatus'

interface UseManualOpenGuardOptions {
  /** La tarjeta u hoja está a la vista: solo entonces se consulta el estado de la puerta peatonal. */
  visible: boolean
  /** El actor puede abrir y eligió condominio (el estado es del condominio de la sesión). */
  enabled: boolean
  /** Envía la orden de apertura. */
  onOpen: (type: ManualOpenType) => void
}

export interface ManualOpenGuard {
  status: GateSafetyStatus
  /** Hay que confirmar antes de abrir el portón. */
  confirming: boolean
  /** Pide abrir: el portón con una persona en la puerta peatonal pasa por la confirmación; el resto abre directo. */
  requestOpen: (type: ManualOpenType) => void
  confirm: () => void
  cancel: () => void
}

/** Aviso y confirmación de la apertura manual del PORTÓN (la puerta peatonal no se ve afectada). */
export function useManualOpenGuard({ visible, enabled, onOpen }: UseManualOpenGuardOptions): ManualOpenGuard {
  const status = useGateSafetyStatus({ enabled: visible && enabled })
  const [confirming, setConfirming] = useState(false)

  return {
    status,
    confirming,
    requestOpen: (type) => {
      if (type === 'vehicular' && status === 'occupied') setConfirming(true)
      else onOpen(type)
    },
    confirm: () => {
      setConfirming(false)
      onOpen('vehicular')
    },
    cancel: () => setConfirming(false),
  }
}
