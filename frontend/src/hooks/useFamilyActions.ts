import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import {
  addMemberToFamily,
  addMembersToFamily,
  removeMemberFromFamily,
  restoreFamily,
  setFamilyHead,
  updateFamily,
} from '@/api/FamilyAPI'
import { invalidateHousehold } from '@/hooks/householdKeys'
import type { Family } from '@/types/index'

/** Las acciones de una familia que se hacen desde su panel; todas refrescan listas, conteos y portada. */
export function useFamilyActions(familyId: string) {
  const queryClient = useQueryClient()
  const refresh = () => invalidateHousehold(queryClient)

  /** Desactivar o activar. Activar en una unidad que ya está ocupada responde 409. */
  const setActive = useMutation({
    mutationFn: (active: boolean) => updateFamily({ id: familyId, formData: { active } }),
    onSuccess: (_family, active) => toast.success(active ? 'Familia activada.' : 'Familia desactivada.'),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  /** El interruptor guarda solo. Encenderlo sin unidad responde 409. */
  const setConcierge = useMutation({
    mutationFn: (enabled: boolean) => updateFamily({ id: familyId, formData: { digitalConciergeEnabled: enabled } }),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  const restore = useMutation({
    mutationFn: () => restoreFamily(familyId),
    onSuccess: () => toast.success('Familia restaurada. Vuelve sin unidad y sin miembros.'),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  const removeMember = useMutation({
    mutationFn: (member: { id: string; name: string }) => removeMemberFromFamily({ familyId, userId: member.id }),
    onSuccess: (_family, member) => toast.success(`${member.name} ya no está en la familia. Sigue teniendo su cuenta.`),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  /** Define quién es el titular del hogar (`null` lo deja sin titular). Exige `families.update`. */
  const setHead = useMutation({
    mutationFn: (head: { userId: string | null; name?: string }) => setFamilyHead({ familyId, userId: head.userId }),
    onSuccess: (_result, head) =>
      toast.success(head.userId === null ? 'La familia quedó sin titular.' : `${head.name ?? 'La persona'} es ahora el titular del hogar.`),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  /** Una persona usa el endpoint simple; varias, el masivo (valida a todas antes de agregar a alguien). */
  const addMembers = useMutation({
    mutationFn: (members: ReadonlyArray<{ id: string; name: string }>): Promise<Family> =>
      members.length === 1 && members[0]
        ? addMemberToFamily({ familyId, userId: members[0].id })
        : addMembersToFamily({ familyId, userIds: members.map((member) => member.id) }),
    onSuccess: (_family, members) =>
      toast.success(
        members.length === 1 && members[0] ? `${members[0].name} se agregó a la familia.` : `Se agregaron ${members.length} personas a la familia.`,
      ),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  return { setActive, setConcierge, restore, removeMember, addMembers, setHead }
}
