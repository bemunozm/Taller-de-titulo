import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { toast } from 'react-toastify'
import { updateAnomalyStatus, type AnomalyEvent } from '@/api/DetectionsAPI'
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import { getUserFacingErrorMessage } from '@/helpers/httpErrors'
import type { AnomalyStatusAction } from '@/helpers/anomaly'
import { ANOMALY_NOTE_MAX_LENGTH } from '@/types/anomaly'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './traceButtons'

interface ResolveAlertDialogProps {
  /** Alerta y acción a confirmar; `null` cierra el diálogo. */
  target: { alertId: string; action: AnomalyStatusAction } | null
  onClose: () => void
}

/**
 * Confirma cómo se resuelve una alerta (revisada, falsa alarma, descartada) o
 * que se vuelve a abrir, con una nota opcional que queda en el historial.
 */
export function ResolveAlertDialog({ target, onClose }: ResolveAlertDialogProps) {
  // La última acción se conserva mientras el diálogo se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(target)
  if (target && target !== shown) setShown(target)

  return (
    <Dialog open={target !== null} onClose={onClose} size="md" className="bg-surface! ring-border! [--gutter:--spacing(6)]">
      {shown ? <ResolveForm key={`${shown.alertId}:${shown.action.target}`} target={shown} onClose={onClose} /> : null}
    </Dialog>
  )
}

function ResolveForm({ target, onClose }: { target: NonNullable<ResolveAlertDialogProps['target']>; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [note, setNote] = useState('')
  const noteId = useId()
  const hintId = useId()
  const { action, alertId } = target
  const reopening = action.target === 'open'

  const mutation = useMutation({
    mutationFn: () => updateAnomalyStatus(alertId, action.target, note),
    onSuccess: (updated) => {
      toast.success(action.toastMessage)
      // La respuesta no trae el flag de la foto de la lista: se conserva el que ya había.
      queryClient.setQueryData<AnomalyEvent>(['anomalies', 'detail', alertId], (previous) => ({
        ...updated,
        hasSnapshot: previous?.hasSnapshot ?? updated.hasSnapshot,
      }))
      void queryClient.invalidateQueries({ queryKey: ['anomalies'] })
      onClose()
    },
    onError: (error: unknown) => {
      toast.error(getUserFacingErrorMessage(error, 'No se pudo actualizar la alerta'))
    },
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!mutation.isPending) mutation.mutate()
      }}
    >
      <DialogTitle className="text-fg!">{action.dialogTitle}</DialogTitle>
      <DialogDescription className="text-fg-muted!">
        {reopening ? 'La alerta vuelve a quedar abierta para que alguien la revise.' : 'Queda en el historial con tu nombre.'}
      </DialogDescription>
      <DialogBody className="flex flex-col gap-1.5">
        <label htmlFor={noteId} className="text-sm font-medium text-fg">
          Nota (opcional)
        </label>
        <textarea
          id={noteId}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={ANOMALY_NOTE_MAX_LENGTH}
          rows={3}
          aria-describedby={hintId}
          className="min-h-20 w-full resize-y rounded-xl border border-border bg-surface p-3 text-base text-fg outline-none transition-[border-color,box-shadow] duration-150 ease-(--ease-out) placeholder:text-fg-muted focus:border-accent focus:ring-[3px] focus:ring-selected motion-reduce:transition-none sm:text-sm"
        />
        <p id={hintId} className="flex justify-between gap-3 text-xs text-fg-muted">
          <span>No escribas nombres ni RUT.</span>
          <span aria-hidden="true">
            {note.length}/{ANOMALY_NOTE_MAX_LENGTH}
          </span>
        </p>
      </DialogBody>
      <DialogActions>
        <button type="button" className={SECONDARY_BUTTON} disabled={mutation.isPending} onClick={onClose}>
          Volver
        </button>
        <button type="submit" className={PRIMARY_BUTTON} disabled={mutation.isPending}>
          {mutation.isPending ? 'Guardando…' : action.confirmLabel}
        </button>
      </DialogActions>
    </form>
  )
}
