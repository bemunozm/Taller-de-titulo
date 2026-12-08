import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { disableUser, enableUser, eraseUserData, resendActivation } from '@/api/UserAPI'
import { invalidateHousehold } from '@/hooks/householdKeys'
import { USERS_KEY } from '@/hooks/useUserList'
import type { ErasureResult, ResendActivationResult, UserListItem } from '@/types/userAdmin'

interface AccountActions {
  disable: UseMutationResult<unknown, Error, UserListItem>
  enable: UseMutationResult<unknown, Error, UserListItem>
  resend: UseMutationResult<ResendActivationResult, Error, UserListItem>
  erase: UseMutationResult<ErasureResult, Error, UserListItem>
}

/**
 * Las cuatro acciones sobre una cuenta (deshabilitar, habilitar, reenviar el correo y borrar sus datos).
 * Cada una avisa con un aviso breve y deja la lista al día; el error lo muestra quien llama (en el panel).
 */
export function useUserAccountActions(): AccountActions {
  const queryClient = useQueryClient()
  // También tras un error: un 403 o 409 significa que la lista quedó vieja. Deshabilitar, habilitar o borrar los
  // datos de una persona cambia además las familias, las unidades (sus personas) y la portada de Configuración.
  const refresh = () => invalidateHousehold(queryClient)

  const disable = useMutation<unknown, Error, UserListItem>({
    mutationFn: (user) => disableUser(user.id),
    // El error de deshabilitar lo muestra la hoja de confirmación, dentro de la hoja.
    onSuccess: (_data, user) => toast.success(`${user.name} quedó deshabilitada.`),
    onSettled: refresh,
  })

  const enable = useMutation<unknown, Error, UserListItem>({
    mutationFn: (user) => enableUser(user.id),
    onSuccess: (_data, user) => toast.success(`${user.name} ya puede entrar de nuevo.`),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  // El error de reenviar (p. ej. el 429) se muestra en el panel, junto al botón.
  const resend = useMutation<ResendActivationResult, Error, UserListItem>({
    mutationFn: (user) => resendActivation(user.id),
    // Reenviar el correo solo cambia la cuenta: no mueve a nadie de familia ni de unidad.
    onSettled: () => queryClient.invalidateQueries({ queryKey: USERS_KEY }),
  })

  const erase = useMutation<ErasureResult, Error, UserListItem>({
    mutationFn: (user) => eraseUserData(user.id),
    onSuccess: (result) => {
      toast.success('Los datos de la cuenta se borraron.')
      if (!result.complete) toast.info('Quedan archivos por borrar: se eliminarán solos en las próximas horas.')
    },
    onSettled: refresh,
  })

  return { disable, enable, resend, erase }
}
