import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { toast } from 'react-toastify'
import { ArrowRightEndOnRectangleIcon, TruckIcon } from '@heroicons/react/24/outline'
import { manualOpen, type ManualOpenType } from '@/api/AccessAPI'
import { isRateLimitError } from '@/helpers/httpErrors'
import { CONDOMINIUMS_QUERY_KEY, useCondominiums } from '@/hooks/useCondominiums'
import { usePermissions } from '@/hooks/usePermissions'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from '@/components/ui/Dialog'

export const MANUAL_OPEN_PERMISSION = 'access.manual-open'
const COOLDOWN_MS = 3000
const CONDOMINIUM_HINT_ID = 'manual-open-condominium-hint'

const TARGETS: Record<ManualOpenType, { button: string; question: string; title: string }> = {
  pedestrian: {
    button: 'Abrir puerta peatonal',
    question: '¿Abrir la puerta peatonal ahora?',
    title: 'Puerta peatonal',
  },
  vehicular: {
    button: 'Abrir portón',
    question: '¿Abrir el portón vehicular ahora?',
    title: 'Portón vehicular',
  },
}

interface ManualOpenVariables {
  type: ManualOpenType
  /** Solo el super-admin lo envía; el resto de los actores nunca. */
  organizationId?: string
}

function errorStatus(error: unknown): number | null {
  return isAxiosError(error) ? (error.response?.status ?? null) : null
}

export function ManualOpenCard() {
  const { hasPermission, isSuperAdmin } = usePermissions()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<ManualOpenType | null>(null)
  const [cooldown, setCooldown] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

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
      setCooldown(true)
      cooldownTimer.current = setTimeout(() => setCooldown(false), COOLDOWN_MS)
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
    onSettled: () => setPending(null),
  })

  if (!hasPermission(MANUAL_OPEN_PERMISSION)) return null

  const busy = mutation.isPending || cooldown
  const buttonsDisabled = busy || needsCondominium
  const describedBy = needsCondominium ? CONDOMINIUM_HINT_ID : undefined

  const condominiumHint = (): string | null => {
    if (!needsCondominium) return null
    if (condominiumsQuery.isLoading) return 'Cargando condominios...'
    if (condominiumsQuery.isError) return 'No se pueden abrir las puertas hasta que cargue la lista de condominios.'
    if (condominiums.length === 0) return 'No hay condominios registrados: crea uno para poder abrir sus puertas.'
    return 'Elige un condominio para habilitar la apertura.'
  }
  const hint = condominiumHint()

  return (
    <section
      aria-labelledby="manual-open-title"
      className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:p-6"
    >
      <h3 id="manual-open-title" className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        Apertura manual
      </h3>

      {isSuperAdmin && (
        <div className="mb-4 space-y-2">
          <CondominiumSelect
            label="Condominio"
            value={selectedCondominium?.id ?? ''}
            onChange={(event) => setSelectedId(event.target.value)}
            disabled={busy}
          />
          {condominiumsQuery.isError && (
            <Button plain className="min-h-11 sm:min-h-0" onClick={() => void condominiumsQuery.refetch()}>
              Reintentar
            </Button>
          )}
          {hint && (
            <p id={CONDOMINIUM_HINT_ID} className="text-sm text-zinc-500 dark:text-zinc-400">
              {hint}
            </p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Button
          color="dark/zinc"
          className="min-h-14 w-full text-base/6 sm:min-h-12"
          disabled={buttonsDisabled}
          aria-describedby={describedBy}
          onClick={() => setPending('pedestrian')}
        >
          <ArrowRightEndOnRectangleIcon />
          {TARGETS.pedestrian.button}
        </Button>
        <Button
          color="blue"
          className="min-h-14 w-full text-base/6 sm:min-h-12"
          disabled={buttonsDisabled}
          aria-describedby={describedBy}
          onClick={() => setPending('vehicular')}
        >
          <TruckIcon />
          {TARGETS.vehicular.button}
        </Button>
      </div>

      <Dialog open={pending !== null} onClose={() => !mutation.isPending && setPending(null)} size="sm">
        {pending && (
          <>
            <DialogTitle>{TARGETS[pending].title}</DialogTitle>
            <DialogDescription>{TARGETS[pending].question}</DialogDescription>
            <DialogBody>
              {isSuperAdmin && selectedCondominium && (
                <p className="text-sm text-zinc-600 dark:text-zinc-400">
                  Condominio: <strong className="text-zinc-900 dark:text-zinc-100">{selectedCondominium.name}</strong>
                </p>
              )}
            </DialogBody>
            <DialogActions className="flex-col-reverse sm:flex-row">
              <Button
                plain
                className="min-h-12 w-full sm:min-h-0 sm:w-auto"
                disabled={mutation.isPending}
                onClick={() => setPending(null)}
              >
                Cancelar
              </Button>
              <Button
                color="blue"
                className="min-h-12 w-full sm:min-h-0 sm:w-auto"
                disabled={mutation.isPending || needsCondominium}
                onClick={() =>
                  mutation.mutate({
                    type: pending,
                    organizationId: isSuperAdmin ? selectedCondominium?.id : undefined,
                  })
                }
              >
                {mutation.isPending ? 'Enviando...' : 'Abrir ahora'}
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </section>
  )
}
