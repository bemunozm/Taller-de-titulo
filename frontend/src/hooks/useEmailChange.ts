import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { cancelEmailChange, confirmEmailChange, requestEmailChange } from '@/api/EmailChangeAPI'
import type { User } from '@/types/index'
import type { EmailChangeCancelled, EmailChangeConfirmed, EmailChangeRequestForm, EmailChangeRequested } from '@/types/emailChange'

/** El usuario de la sesión (`useAuth`) y el del perfil (`ProfileView`) viven en cachés distintas: se tocan las dos. */
const USER_KEYS = [['user'], ['currentUser']] as const

function patchUserCaches(queryClient: QueryClient, patch: (user: User) => User): void {
  for (const key of USER_KEYS) {
    queryClient.setQueryData<User>(key, (user) => (user ? patch(user) : user))
  }
}

function invalidateUserCaches(queryClient: QueryClient): Promise<unknown> {
  return Promise.all(USER_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: key })))
}

/**
 * Pide el cambio. El aviso de "pendiente" aparece al instante con lo que responde el servidor, sin esperar la recarga.
 * `gcTime: 0`: la contraseña viaja en las variables de la mutación y no debe quedar en la caché al terminar.
 */
export function useRequestEmailChange() {
  const queryClient = useQueryClient()
  return useMutation<EmailChangeRequested, Error, EmailChangeRequestForm>({
    mutationFn: requestEmailChange,
    gcTime: 0,
    onSuccess: (result) => {
      patchUserCaches(queryClient, (user) => ({
        ...user,
        pendingEmail: result.pendingEmail,
        pendingEmailExpiresAt: result.pendingEmailExpiresAt,
      }))
      void invalidateUserCaches(queryClient)
    },
  })
}

/**
 * Cancela el pendiente. Con `cancelled: false` (ya no había uno: venció, lo confirmaron o lo canceló otra pestaña) el
 * resultado se vuelve a leer igual: las dos cachés del usuario se refrescan en ambos casos.
 */
export function useCancelEmailChange() {
  const queryClient = useQueryClient()
  return useMutation<EmailChangeCancelled, Error, void>({
    mutationFn: cancelEmailChange,
    onSuccess: () => {
      patchUserCaches(queryClient, (user) => ({ ...user, pendingEmail: undefined, pendingEmailExpiresAt: undefined }))
      void invalidateUserCaches(queryClient)
    },
  })
}

/**
 * Confirma el cambio con el token del enlace, SOLO tras el clic de la persona. El token es de un solo uso, así que no
 * hay reintento automático. `gcTime: 0`: el token viaja en las variables y no debe quedar en la caché. Con la sesión
 * conservada refresca al usuario (el correo ya es el nuevo).
 */
export function useConfirmEmailChange() {
  const queryClient = useQueryClient()
  return useMutation<EmailChangeConfirmed, Error, string>({
    mutationFn: (token) => confirmEmailChange(token),
    gcTime: 0,
    retry: false,
    onSuccess: (result) => {
      if (result.sessionKept) void invalidateUserCaches(queryClient)
    },
  })
}
