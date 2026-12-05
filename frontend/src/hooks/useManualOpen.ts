import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { toast } from 'react-toastify'
import { manualOpen, type ManualOpenType } from '@/api/AccessAPI'
import { MANUAL_OPEN_PERMISSION } from '@/helpers/accessRequirement'
import { isRateLimitError } from '@/helpers/httpErrors'
import { CONDOMINIUMS_QUERY_KEY, useCondominiums } from '@/hooks/useCondominiums'
import { usePermissions } from '@/hooks/usePermissions'
import type { CondominiumOption } from '@/types/index'

export { MANUAL_OPEN_PERMISSION }

export const MANUAL_OPEN_COOLDOWN_MS = 3000
export const CONDOMINIUM_HINT_ID = 'manual-open-condominium-hint'

export const MANUAL_OPEN_TARGETS: Record<ManualOpenType, { label: string }> = {
  pedestrian: { label: 'Puerta peatonal' },
  vehicular: { label: 'Portón vehicular' },
}

/** Resultado de la última orden, mientras dura la espera posterior. */
export type ManualOpenOutcome = 'delivered' | 'not-delivered'

interface ManualOpenVariables {
  type: ManualOpenType
  /** Solo el super-admin lo envía; el resto de los actores nunca. */
  organizationId?: string
}

function errorStatus(error: unknown): number | null {
  return isAxiosError(error) ? (error.response?.status ?? null) : null
}

export interface UseManualOpen {
  canOpen: boolean
  isSuperAdmin: boolean
  /** Lista de condominios (vacía para quien no es super-admin). */
  condominiums: CondominiumOption[]
  isLoadingCondominiums: boolean
  isCondominiumsError: boolean
  refetchCondominiums: () => void
  selectedCondominium: CondominiumOption | null
  selectCondominium: (id: string) => void
  /** El super-admin aún no eligió condominio: no se puede abrir. */
  needsCondominium: boolean
  /** Por qué no se puede abrir todavía (solo super-admin), o `null`. */
  condominiumHint: string | null
  /** Tipo de apertura en vuelo, o `null`. */
  pendingType: ManualOpenType | null
  /** Espera de 3 s tras una orden con éxito. */
  cooldown: boolean
  outcome: ManualOpenOutcome | null
  /** Hay una orden en vuelo o en espera: no se admite otra. */
  busy: boolean
  open: (type: ManualOpenType) => void
}

/** Lógica de la apertura manual del portón y la puerta, compartida por la tarjeta del panel y la hoja "Abrir acceso". */
export function useManualOpen(): UseManualOpen {
  const { hasPermission, isSuperAdmin } = usePermissions()
  const queryClient = useQueryClient()
  const [pendingType, setPendingType] = useState<ManualOpenType | null>(null)
  const [cooldown, setCooldown] = useState(false)
  const [outcome, setOutcome] = useState<ManualOpenOutcome | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Guarda síncrona: `isPending` tarda un render en reflejarse y dos confirmaciones en el mismo tick enviarían dos órdenes.
  const inFlightRef = useRef(false)

  // Solo el super-admin elige condominio: para el resto no se pide ni se envía nada.
  const condominiumsQuery = useCondominiums(isSuperAdmin)
  const condominiums = condominiumsQuery.data ?? []

  useEffect(
    () => () => {
      if (cooldownTimer.current) clearTimeout(cooldownTimer.current)
    },
    [],
  )

  // Un único condominio se preselecciona; una selección que ya no existe en la lista no cuenta.
  const onlyCondominium = condominiums.length === 1 ? condominiums[0] : null
  const selectedCondominium =
    condominiums.find((condominium) => condominium.id === selectedId) ?? onlyCondominium ?? null
  const needsCondominium = isSuperAdmin && selectedCondominium === null

  const mutation = useMutation({
    mutationFn: ({ type, organizationId }: ManualOpenVariables) => manualOpen(type, organizationId),
    onSuccess: (result, { type }) => {
      const target = type === 'vehicular' ? 'al portón' : 'a la puerta'
      const module = type === 'vehicular' ? 'del portón' : 'de la puerta'
      if (result.delivered) {
        toast.success(`Orden enviada ${target}`)
      } else {
        toast.warning(`El módulo ${module} no está conectado. Intenta de nuevo en un momento.`)
      }
      setOutcome(result.delivered ? 'delivered' : 'not-delivered')
      setCooldown(true)
      if (cooldownTimer.current) clearTimeout(cooldownTimer.current)
      cooldownTimer.current = setTimeout(() => {
        setCooldown(false)
        setOutcome(null)
      }, MANUAL_OPEN_COOLDOWN_MS)
    },
    onError: (error: unknown) => {
      const status = errorStatus(error)
      if (isRateLimitError(error)) {
        toast.error('Espera un momento antes de volver a abrir')
      } else if (status === 403) {
        toast.error('No tienes permiso para abrir las puertas de este condominio')
      } else if (status === 400 && isSuperAdmin) {
        // El condominio pudo borrarse tras cargar la lista: se descarta y se recarga.
        setSelectedId('')
        void queryClient.invalidateQueries({ queryKey: CONDOMINIUMS_QUERY_KEY })
        toast.error('El condominio seleccionado no existe. Elige otro de la lista')
      } else {
        toast.error('No se pudo enviar la orden de apertura')
      }
    },
    onSettled: () => {
      inFlightRef.current = false
      setPendingType(null)
    },
  })

  const { mutate } = mutation
  const busy = mutation.isPending || cooldown

  const open = useCallback(
    (type: ManualOpenType) => {
      if (inFlightRef.current) return
      inFlightRef.current = true
      setPendingType(type)
      mutate({ type, organizationId: isSuperAdmin ? selectedCondominium?.id : undefined })
    },
    [mutate, isSuperAdmin, selectedCondominium?.id],
  )

  const condominiumHint = (): string | null => {
    if (!needsCondominium) return null
    if (condominiumsQuery.isLoading) return 'Cargando condominios...'
    if (condominiumsQuery.isError) return 'No se pueden abrir las puertas hasta que cargue la lista de condominios.'
    if (condominiums.length === 0) return 'No hay condominios registrados: crea uno para poder abrir sus puertas.'
    return 'Elige un condominio para habilitar la apertura.'
  }

  return {
    canOpen: hasPermission(MANUAL_OPEN_PERMISSION),
    isSuperAdmin,
    condominiums,
    isLoadingCondominiums: condominiumsQuery.isLoading,
    isCondominiumsError: condominiumsQuery.isError,
    refetchCondominiums: () => void condominiumsQuery.refetch(),
    selectedCondominium,
    selectCondominium: setSelectedId,
    needsCondominium,
    condominiumHint: condominiumHint(),
    pendingType,
    cooldown,
    outcome,
    busy,
    open,
  }
}
