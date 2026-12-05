import {useQuery, useQueryClient} from '@tanstack/react-query'
import { getUser, signOutUser } from "@/api/AuthAPI";
import { useCallback } from 'react'
import { ApiError } from "@/helpers/httpErrors";
import { webSocketService } from '@/services/WebSocketService'

function isAuthRejection(error: unknown): boolean {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

export const useAuth = () => {
    const queryClient = useQueryClient()
    const { data, isError, isLoading } = useQuery({
        queryKey: ['user'],
        queryFn: getUser,
        // Un reintento ante fallos transitorios, pero no ante un 401/403: sin sesión
        // reintentar solo retrasa ~1 s la landing y el redirect al login.
        retry: (failureCount, error) => failureCount < 1 && !isAuthRejection(error),
        refetchOnWindowFocus: false
    });

    const logout = useCallback(async () => {
        // El socket de la sesión se cierra ya, sin esperar a que el cambio
        // de usuario llegue a `RealtimeConnection` (P6).
        webSocketService.disconnect()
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

    return { data, isError, isLoading, logout }
}
