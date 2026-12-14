import api, { authApi } from "@/lib/axios";
import { isAxiosError } from "axios";
import { ApiError, RATE_LIMIT_MESSAGE, getUserFacingErrorMessage, isRateLimitError, toApiError } from "@/helpers/httpErrors";
import { userSchema } from "@/types/index";
import type { CheckPasswordForm, ConfirmToken, ForgotPasswordForm, NewPasswordForm, RequestConfirmationCodeForm, UserLoginForm } from "@/types/index";

// Shape de error nativo de better-auth (`/api/auth/*`) — distinto del shape
// `{ message, error, statusCode }` que usan los endpoints propios de Nest.
interface BetterAuthErrorBody {
    message?: string
    code?: string
}

function getBetterAuthErrorMessage(error: unknown, fallback: string): string {
    if (isRateLimitError(error)) {
        return RATE_LIMIT_MESSAGE
    }
    if (isAxiosError<BetterAuthErrorBody>(error) && error.response?.data?.message) {
        return error.response.data.message
    }
    return fallback
}

// Endpoints públicos de auth (con throttling): un 429 se muestra como
// "Demasiados intentos…" y un error sin respuesta (red caída) también lanza,
// en vez de resolver `undefined` y parecer un éxito.

export async function confirmAccount(formData: ConfirmToken) {
    try {
        const url = '/auth/confirm-account'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        throw new Error(getUserFacingErrorMessage(error, 'El enlace de confirmación es inválido o expiró'))
    }
}

export async function requestConfirmationCode(formData: RequestConfirmationCodeForm) {
    try {
        const url = '/auth/request-code'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        throw new Error(getUserFacingErrorMessage(error, 'No se pudo enviar el código de confirmación'))
    }
}

/**
 * Tarea #20: login vía better-auth (`POST /api/auth/sign-in/email`) — setea
 * la cookie de sesión httpOnly automáticamente (withCredentials en `authApi`),
 * ya no devuelve/guarda un JWT en localStorage.
 */
export async function authenticateUser(formData: UserLoginForm) {
    try {
        const url = '/sign-in/email'
        const { data } = await authApi.post(url, formData)
        return data
    } catch (error) {
        throw new Error(getBetterAuthErrorMessage(error, 'Credenciales inválidas'))
    }
}

/** Tarea #20: cierra la sesión de better-auth (limpia la cookie httpOnly en el servidor). */
export async function signOutUser() {
    try {
        await authApi.post('/sign-out')
    } catch (error) {
        // Best-effort: si la llamada de red falla, igual se limpia el estado
        // local (ver useAuth.logout) — no bloqueamos el cierre de sesión local.
        console.error('Error al cerrar sesión en el servidor:', error)
    }
}

export async function forgotPassword(formData: ForgotPasswordForm) {
    try {
        const url = '/auth/forgot-password'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        throw new Error(getUserFacingErrorMessage(error, 'No se pudo enviar el correo de recuperación'))
    }
}

export async function validateToken(formData: ConfirmToken) {
    try {
        const url = '/auth/validate-token'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        throw new Error(getUserFacingErrorMessage(error, 'El enlace de recuperación es inválido o expiró'))
    }
}

export async function updatePasswordWithToken({formData, token}: {formData: NewPasswordForm, token: ConfirmToken['token']}) {
    try {
        const url = `/auth/reset-password`
        const { data } = await api.post<string>(url, { token: token, password: formData.password })
        return data
    } catch (error) {
        throw new Error(getUserFacingErrorMessage(error, 'No se pudo actualizar la contraseña'))
    }
}

export async function getUser() {
    try {
        const { data } = await api('/auth/user')
        const response = userSchema.safeParse(data)
        if(response.success) {
            return response.data
        }
        throw new Error('Error al validar los datos del usuario')
    } catch (error) {
        if(isAxiosError(error) && error.response) {
            // ApiError conserva el status: useAuth no reintenta un 401/403 (visitante sin sesión).
            throw new ApiError(error.response.data.message, error.response.status)
        }
        throw error
    }
}

export async function checkPassword(formData: CheckPasswordForm) {
    try {
        const url = '/auth/check-password'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        if(isAxiosError(error) && error.response) {
            throw new Error(error.response.data.message)
        }
    }
}

// 409 si el teléfono ya lo usa otro usuario: `{ ..., field: 'phone' }` (ver ApiError.field).
export async function updateProfile(formData: { name: string; phone?: string; age?: number }) {
    try {
        const url = '/auth/profile'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        throw toApiError(error, 'Error al actualizar el perfil', {
            409: 'El teléfono ya está en uso',
        })
    }
}

export async function updateCurrentUserPassword(formData: { current_password: string; password: string }) {
    try {
        const url = '/auth/update-password'
        const { data } = await api.post<string>(url, formData)
        return data
    } catch (error) {
        // 429 (contador de contraseñas incorrectas): conserva el mensaje del servidor y `retryAfterSeconds`.
        throw toApiError(error, 'Error al actualizar la contraseña', {}, { keepRateLimitMessage: true })
    }
}

export async function uploadProfilePicture(file: File) {
    try {
        const formData = new FormData()
        formData.append('file', file)
        
        const url = '/auth/upload-profile-picture'
        const { data } = await api.post<{ url: string }>(url, formData, {
            headers: {
                'Content-Type': 'multipart/form-data'
            }
        })
        return data
    } catch (error) {
        if(isAxiosError(error) && error.response) {
            throw new Error(error.response.data.message)
        }
        throw new Error('Error al subir la imagen de perfil')
    }
}

export async function deleteProfilePicture() {
    try {
        const url = '/auth/delete-profile-picture'
        const { data } = await api.delete<string>(url)
        return data
    } catch (error) {
        if(isAxiosError(error) && error.response) {
            throw new Error(error.response.data.message)
        }
        throw new Error('Error al eliminar la imagen de perfil')
    }
}

/** Las dos versiones que se aceptan juntas: la política de privacidad y los términos de uso. */
export interface AcceptedLegalVersions {
    privacy: string
    /** Solo si la sesión informa `currentTermsVersion`: un backend anterior a los términos no la conoce y no la recibe. */
    terms?: string | undefined
}

/**
 * Registra que la persona leyó la política de privacidad y aceptó los términos de uso, en esas versiones
 * (idempotente). El servidor solo acepta las vigentes (`currentPrivacyPolicyVersion` y `currentTermsVersion` de
 * `GET /auth/user`): con otra responde 400.
 */
export async function acceptPrivacyPolicy({ privacy, terms }: AcceptedLegalVersions): Promise<void> {
    try {
        await api.post('/auth/onboarding/accept-privacy', terms === undefined ? { version: privacy } : { version: privacy, termsVersion: terms })
    } catch (error) {
        throw toApiError(error, 'No pudimos registrar tu aceptación. Inténtalo de nuevo.', {
            400: 'Esas versiones de la política o de los términos ya no son las vigentes.',
        })
    }
}

/** Marca el onboarding como terminado (idempotente). 409 si la política no fue aceptada o la aceptada ya no es la vigente. */
export async function completeOnboarding(): Promise<void> {
    try {
        await api.post('/auth/onboarding/complete')
    } catch (error) {
        throw toApiError(error, 'No pudimos terminar la configuración. Inténtalo de nuevo.', {
            409: 'Antes de terminar tienes que aceptar la versión vigente de la política de privacidad.',
        })
    }
}
