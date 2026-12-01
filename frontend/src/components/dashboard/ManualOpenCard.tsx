import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { ArrowRightEndOnRectangleIcon, TruckIcon } from '@heroicons/react/24/outline'
import { manualOpen, type ManualOpenType } from '@/api/AccessAPI'
import { isRateLimitError } from '@/helpers/httpErrors'
import { usePermissions } from '@/hooks/usePermissions'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from '@/components/ui/Dialog'

export const MANUAL_OPEN_PERMISSION = 'access.manual-open'
const COOLDOWN_MS = 3000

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

export function ManualOpenCard() {
  const { hasPermission } = usePermissions()
  const [pending, setPending] = useState<ManualOpenType | null>(null)
  const [cooldown, setCooldown] = useState(false)
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (cooldownTimer.current) clearTimeout(cooldownTimer.current)
    },
    [],
  )

  const mutation = useMutation({
    mutationFn: manualOpen,
    onSuccess: (result) => {
      if (result.delivered) {
        toast.success('Orden enviada a la puerta')
      } else {
        toast.warning('El módulo de la puerta no está conectado')
      }
      setCooldown(true)
      cooldownTimer.current = setTimeout(() => setCooldown(false), COOLDOWN_MS)
    },
    onError: (error: unknown) => {
      if (isRateLimitError(error)) {
        toast.error('Espera un momento antes de volver a abrir')
      } else {
        toast.error('No se pudo enviar la orden de apertura')
      }
    },
    onSettled: () => setPending(null),
  })

  if (!hasPermission(MANUAL_OPEN_PERMISSION)) return null

  const busy = mutation.isPending || cooldown

  return (
    <section
      aria-labelledby="manual-open-title"
      className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:p-6"
    >
      <h3 id="manual-open-title" className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        Apertura manual
      </h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Button
          color="dark/zinc"
          className="min-h-14 w-full text-base/6 sm:min-h-12"
          disabled={busy}
          onClick={() => setPending('pedestrian')}
        >
          <ArrowRightEndOnRectangleIcon />
          {TARGETS.pedestrian.button}
        </Button>
        <Button
          color="blue"
          className="min-h-14 w-full text-base/6 sm:min-h-12"
          disabled={busy}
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
            <DialogBody />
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
                disabled={mutation.isPending}
                onClick={() => mutation.mutate(pending)}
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
