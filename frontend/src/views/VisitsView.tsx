import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { getVisits } from '@/api/VisitAPI'
import { ResidentVisits } from '@/components/visits/ResidentVisits'
import { StaffVisits } from '@/components/visits/StaffVisits'
import { VisitConfirmDialog, type VisitConfirmAction } from '@/components/visits/VisitConfirmDialog'
import { VisitFormSheet } from '@/components/visits/VisitFormSheet'
import { VisitPassSheet } from '@/components/visits/VisitPassSheet'
import type { VisitFormMode, VisitFormTarget } from '@/components/visits/visitFormModel'
import { canShowVisitQr, isVisitQrWithheld, VISIT_QR_WITHHELD_MESSAGE } from '@/helpers/visitStatus'
import { usePermissions } from '@/hooks/usePermissions'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import type { Visit } from '@/types/index'

/** `?new=1` abre el formulario de nueva visita. */
const NEW_PARAM = 'new'
/** `?visit=<id>` abre el pase de esa visita. */
const VISIT_PARAM = 'visit'

const CREATE_TARGET: VisitFormTarget = { mode: 'create' }

/**
 * Vista de visitas. El personal (`condominium.view-all`) ve la gestión de todo
 * el condominio; el resto ve sus visitas como pases. Orquesta lo que ambas
 * comparten: la lista, el formulario, el pase abierto y las confirmaciones.
 */
export function VisitsView() {
  const { data: visits = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['visits'],
    queryFn: getVisits,
  })
  const { hasPermission, isSuperAdmin } = usePermissions()
  const { canCreate } = useVisitPermissions()
  const [params, setParams] = useSearchParams()

  const [formTarget, setFormTarget] = useState<VisitFormTarget | null>(null)
  const [confirmAction, setConfirmAction] = useState<VisitConfirmAction | null>(null)
  // Visita recién creada: el pase se abre antes de que la lista termine de refrescarse.
  const [createdVisit, setCreatedVisit] = useState<Visit | null>(null)

  const isStaff = hasPermission('condominium.view-all') || isSuperAdmin

  const wantsNewVisit = params.get(NEW_PARAM) === '1'
  const activeForm = formTarget ?? (wantsNewVisit && canCreate ? CREATE_TARGET : null)

  const passId = params.get(VISIT_PARAM)
  const passVisit = passId
    ? (visits.find((visit) => visit.id === passId) ?? (createdVisit?.id === passId ? createdVisit : null))
    : null

  // Una sola actualización por evento: las funcionales de React Router no se encolan,
  // así que dos llamadas seguidas se pisarían entre sí.
  const updateParams = useCallback(
    (changes: Readonly<Record<string, string | null>>) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          for (const [name, value] of Object.entries(changes)) {
            if (value === null) {
              next.delete(name)
            } else {
              next.set(name, value)
            }
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  // Visitas que esta pantalla acaba de eliminar. El cambio de URL de React Router va en una transición y la lista
  // refrescada puede pintarse antes: sin esto, "Visita eliminada" iría seguido de "No encontramos esa visita".
  const deletedIdsRef = useRef<ReadonlySet<string>>(new Set())

  // Un enlace a una visita que ya no existe: avisa y limpia el parámetro.
  useEffect(() => {
    if (passId && !isLoading && !isError && !passVisit) {
      if (!deletedIdsRef.current.has(passId)) {
        toast.info('No encontramos esa visita.')
      }
      updateParams({ [VISIT_PARAM]: null })
    }
  }, [passId, isLoading, isError, passVisit, updateParams])

  // Estable: la agenda memoiza sus filas con esta función.
  const selectVisit = useCallback(
    (visit: Visit | null) => updateParams({ [VISIT_PARAM]: visit ? visit.id : null }),
    [updateParams],
  )
  const openPass = (visit: Visit) => updateParams({ [VISIT_PARAM]: visit.id })
  const closePass = () => updateParams({ [VISIT_PARAM]: null })

  const closeForm = () => {
    setFormTarget(null)
    if (wantsNewVisit) updateParams({ [NEW_PARAM]: null })
  }

  const handleSaved = (visit: Visit, mode: VisitFormMode) => {
    setFormTarget(null)
    // El personal selecciona la visita creada aunque no tenga código; el residente abre su pase.
    const showPass = mode !== 'edit' && (isStaff || canShowVisitQr(visit))
    if (showPass) setCreatedVisit(visit)
    // Cerrar el formulario y abrir el pase es un solo cambio de la URL.
    if (showPass || wantsNewVisit) {
      updateParams({ [NEW_PARAM]: null, ...(showPass ? { [VISIT_PARAM]: visit.id } : {}) })
    }
    if (mode === 'edit') return

    // El código solo lo recibe el anfitrión y su familia: al crear para otro llega sin él.
    if (isVisitQrWithheld(visit)) {
      toast.info(VISIT_QR_WITHHELD_MESSAGE)
    }
  }

  const handleEditFromPass = (visit: Visit) => {
    closePass()
    setFormTarget({ mode: 'edit', visit })
  }

  // Una visita eliminada deja de existir: suelta `?visit=` antes del refetch o saldría "No encontramos esa visita".
  const handleConfirmDone = (action: VisitConfirmAction) => {
    if (action.kind !== 'delete') return
    deletedIdsRef.current = new Set(deletedIdsRef.current).add(action.visit.id)
    if (action.visit.id === passId) closePass()
  }

  const handleCancelFromPass =(visit: Visit) => {
    closePass()
    setConfirmAction({ kind: 'cancel', visit })
  }

  return (
    <>
      {isStaff ? (
        <StaffVisits
          visits={visits}
          isLoading={isLoading}
          isError={isError}
          onRetry={() => void refetch()}
          onCreate={() => setFormTarget(CREATE_TARGET)}
          onEdit={(visit) => setFormTarget({ mode: 'edit', visit })}
          onCancel={(visit) => setConfirmAction({ kind: 'cancel', visit })}
          onDelete={(visit) => setConfirmAction({ kind: 'delete', visit })}
          selectedVisit={passVisit}
          onSelect={selectVisit}
        />
      ) : (
        <ResidentVisits
          visits={visits}
          isLoading={isLoading}
          isError={isError}
          onRetry={() => void refetch()}
          onCreate={() => setFormTarget(CREATE_TARGET)}
          onOpenPass={openPass}
          onEdit={(visit) => setFormTarget({ mode: 'edit', visit })}
          onCancel={(visit) => setConfirmAction({ kind: 'cancel', visit })}
          onDelete={(visit) => setConfirmAction({ kind: 'delete', visit })}
          onInviteAgain={(visit) => setFormTarget({ mode: 'invite', visit })}
        />
      )}

      <VisitFormSheet target={activeForm} onClose={closeForm} onSaved={handleSaved} />
      <VisitPassSheet
        visit={isStaff ? null : passVisit}
        onClose={closePass}
        onEdit={handleEditFromPass}
        onCancel={handleCancelFromPass}
      />
      <VisitConfirmDialog
        action={confirmAction}
        onClose={() => setConfirmAction(null)}
        onDone={handleConfirmDone}
      />
    </>
  )
}
