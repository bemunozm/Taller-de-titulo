import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { toast } from 'react-toastify'
import { deleteFamily, updateFamily } from '@/api/FamilyAPI'
import { DANGER_SOLID_BUTTON } from '@/components/household/panelParts'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { describeDeleteEffect, familyUnitLabel } from '@/helpers/familyDisplay'
import { getFamilyState } from '@/helpers/familyFilters'
import { invalidateHousehold } from '@/hooks/householdKeys'
import type { FamilyDetail, FamilyListItem } from '@/types/index'

interface FamilyDeleteDialogProps {
  /** Familia a eliminar; `null` cierra. */
  family: FamilyListItem | FamilyDetail | null
  /** Cuántas personas tiene (para decir cuántas quedan sin familia). */
  memberCount: number
  onClose: () => void
  /** Se llamó al eliminar, antes de refrescar la lista. */
  onDeleted?: (family: FamilyListItem | FamilyDetail) => void
  /** Puede ofrecer "Mejor desactivarla" (`families.update`). */
  canUpdate: boolean
}

/**
 * Eliminar ya no borra: la familia pasa a "Eliminadas" y se puede restaurar. El diálogo dice lo que
 * pasa con su unidad y sus personas, y ofrece desactivarla, que además conserva la unidad y los miembros.
 */
export function FamilyDeleteDialog({ family, memberCount, onClose, onDeleted, canUpdate }: FamilyDeleteDialogProps) {
  const queryClient = useQueryClient()
  // La última familia se conserva mientras la hoja se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(family)
  const [previous, setPrevious] = useState(family)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  if (family !== previous) {
    setPrevious(family)
    if (family) {
      setShown(family)
      setErrorMessage(null)
    }
  }

  const refresh = () => invalidateHousehold(queryClient)

  const remove = useMutation({
    mutationFn: (target: FamilyListItem | FamilyDetail) => deleteFamily(target.id),
    onSuccess: (_data, target) => {
      toast.success('Familia eliminada. Se puede restaurar desde "Eliminadas".')
      onDeleted?.(target)
      onClose()
    },
    onError: (error) => setErrorMessage(error.message),
    onSettled: refresh,
  })

  const deactivate = useMutation({
    mutationFn: (target: FamilyListItem | FamilyDetail) => updateFamily({ id: target.id, formData: { active: false } }),
    onSuccess: () => {
      toast.success('Familia desactivada.')
      onClose()
    },
    onError: (error) => setErrorMessage(error.message),
    onSettled: refresh,
  })

  const busy = remove.isPending || deactivate.isPending
  const canDeactivate = canUpdate && shown !== null && getFamilyState(shown) === 'active'
  const handleClose = () => {
    if (!busy) onClose()
  }

  return (
    <BottomSheet open={family !== null} onClose={handleClose} dismissible={!busy} size="sm" desktopSurface="surface" spacious>
      <BottomSheetHeader title={`¿Eliminar la familia ${shown?.name ?? ''}?`} showClose={false} />
      <BottomSheetBody className="flex flex-col gap-3">
        <p className="text-sm leading-relaxed text-fg-muted">
          {describeDeleteEffect(shown ? familyUnitLabel(shown.unit) : null, memberCount)}
        </p>
        {canDeactivate ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => shown && deactivate.mutate(shown)}
            className="inline-flex min-h-11 items-center self-start rounded-md text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
          >
            {deactivate.isPending ? 'Desactivando…' : 'Mejor desactivarla'}
          </button>
        ) : null}
        {errorMessage ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
            {errorMessage}
          </p>
        ) : null}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} disabled={busy} onClick={handleClose}>
            Cancelar
          </button>
          <button
            type="button"
            className={clsx(DANGER_SOLID_BUTTON, 'flex-1 lg:flex-none')}
            disabled={busy}
            onClick={() => {
              setErrorMessage(null)
              if (shown) remove.mutate(shown)
            }}
          >
            {remove.isPending ? 'Eliminando…' : 'Eliminar'}
          </button>
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
