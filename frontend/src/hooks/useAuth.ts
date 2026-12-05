import {useQuery, useQueryClient} from '@tanstack/react-query'
import { getUser, signOutUser } from "@/api/AuthAPI";
import { useCallback } from 'react'
import { ApiError } from "@/helpers/httpErrors";
import { MEDIA_QUERY_KEY } from "@/helpers/mediaPaths";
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
            queryClient.removeQueries({ queryKey: ['user'] })
            // Las imágenes en caché son de esta sesión: no deben sobrevivir al cierre.
            queryClient.removeQueries({ queryKey: [MEDIA_QUERY_KEY] })
            // optionally clear all queries: queryClient.clear()
        } catch {
            // ignore
        }
    }, [queryClient])

    return { data, isError, isLoading, logout }
}
