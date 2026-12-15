import {useQuery, useQueryClient} from '@tanstack/react-query'
import { getUser, signOutUser } from "@/api/AuthAPI";
import { useCallback } from 'react'
import { ApiError } from "@/helpers/httpErrors";
import { webSocketService } from '@/services/WebSocketService'

/** `true` si el servidor rechazó la sesión (401/403); falso ante red caída, 5xx o timeout. */
export function isAuthRejection(error: unknown): boolean {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

export const useAuth = () => {
    const queryClient = useQueryClient()
    const { data, error, isError, isFetching, isLoading, refetch } = useQuery({
        queryKey: ['user'],
        queryFn: getUser,
        // Un reintento ante fallos transitorios, pero no ante un 401/403: sin sesión
        // reintentar solo retrasa ~1 s el redirect al login.
        retry: (failureCount, error) => failureCount < 1 && !isAuthRejection(error),
        refetchOnWindowFocus: false
    });

    const logout = useCallback(async () => {
        // El socket de la sesión se cierra ya, sin esperar a que el cambio
        // de usuario llegue a `RealtimeConnection` (P6).
        webSocketService.disconnect()
        // Da de baja ESTE equipo de los avisos con Vigilia cerrada mientras la sesión aún vale, para que
        // la próxima persona que lo use no reciba los avisos de esta. Best-effort y con tope de espera:
        // nunca lanza ni retrasa el cierre de sesión más de unos segundos.
        try {
            // Carga perezosa: solo se necesita al cerrar sesión, no en el arranque.
            const { releaseThisDevice } = await import('@/services/pushDeviceSession')
            await releaseThisDevice()
        } catch {
            // Nunca impide cerrar la sesión.
        }
        // Tarea #20: cierra la sesión de better-auth (limpia la cookie httpOnly
        // en el servidor) y luego limpia el cache local del usuario.
        await signOutUser()
        try {
            // Toda la caché es de esta sesión (pases, códigos QR, solicitudes,
            // imágenes): no debe verse un instante en la sesión siguiente del
            // mismo navegador. Primero se cancelan las consultas en vuelo para que
            // no vuelvan a poblarla con datos de la sesión que se cierra.
            await queryClient.cancelQueries()
            queryClient.clear()
        } catch {
            // ignore
        }
    }, [queryClient])

    return { data, error, isError, isFetching, isLoading, logout, refetch }
}
