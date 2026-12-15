import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'react-toastify'
import { checkInVisit, checkOutVisit } from '@/api/VisitAPI'
import type { Visit } from '@/types/index'

export type VisitCheckKind = 'check-in' | 'check-out'

interface VisitCheckVariables {
  kind: VisitCheckKind
  visit: Visit
}

const COPY = {
  'check-in': { success: 'Entrada registrada', failure: 'No se pudo registrar la entrada' },
  'check-out': { success: 'Salida registrada', failure: 'No se pudo registrar la salida' },
} as const

/**
 * Registrar entrada o salida de una visita. Avisa con el nombre del visitante,
 * muestra el mensaje del servidor si falla y refresca `['visits']` también
 * tras un error (un 409 significa que la visita cambió de estado).
 *
 * Lleva las visitas en vuelo una por una: un segundo envío de la misma visita
 * (doble clic, o panel y fila a la vez) se ignora, y varias visitas distintas
 * pueden estar ocupadas al mismo tiempo.
 */
export function useVisitCheck(): {
  run: (kind: VisitCheckKind, visit: Visit) => Promise<void>
  /** `true` si la acción de esa visita se está enviando. */
  isBusy: (visitId: string) => boolean
} {
  const queryClient = useQueryClient()
  // La ref decide de inmediato (un segundo clic llega antes de que React re-renderice);
  // el estado solo existe para pintar el estado ocupado.
  const inFlight = useRef<Set<string>>(new Set())
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())

  const { mutateAsync } = useMutation({
    mutationFn: ({ kind, visit }: VisitCheckVariables) =>
      kind === 'check-in' ? checkInVisit(visit.id) : checkOutVisit(visit.id),
    onSuccess: (_data, { kind, visit }) => {
      toast.success(`${COPY[kind].success}: ${visit.visitorName}`)
    },
    onError: (error: Error, { kind }) => {
      toast.error(error.message || `${COPY[kind].failure}. Inténtalo de nuevo.`)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['visits'] }),
  })

  const run = useCallback(
    async (kind: VisitCheckKind, visit: Visit): Promise<void> => {
      if (inFlight.current.has(visit.id)) return

      inFlight.current.add(visit.id)
      setBusyIds(new Set(inFlight.current))
      try {
        await mutateAsync({ kind, visit })
      } catch {
        // El aviso ya salió en onError.
      } finally {
        inFlight.current.delete(visit.id)
        setBusyIds(new Set(inFlight.current))
      }
    },
    [mutateAsync],
  )

  const isBusy = useCallback((visitId: string) => busyIds.has(visitId), [busyIds])

  return { run, isBusy }
}
