import { z } from 'zod'

/** Cambio del correo propio con contraseña y confirmación de la dirección nueva (contracts/account-email-change.json). */

export interface EmailChangeRequestForm {
  newEmail: string
  currentPassword: string
}

/** Las direcciones llegan ENMASCARADAS (n•••@e•••.com): el frontend nunca recibe la nueva completa. */
export const emailChangeRequestedSchema = z.object({
  message: z.string(),
  pendingEmail: z.string().min(1),
  pendingEmailExpiresAt: z.string().min(1),
})
export type EmailChangeRequested = z.infer<typeof emailChangeRequestedSchema>

export const emailChangeCancelledSchema = z.object({
  message: z.string(),
  cancelled: z.boolean(),
})
export type EmailChangeCancelled = z.infer<typeof emailChangeCancelledSchema>

export const emailChangeConfirmedSchema = z.object({
  message: z.string(),
  email: z.string().min(1),
  /** La sesión de esta cuenta que traía la petición sigue abierta. */
  sessionKept: z.boolean(),
  /** Se cerraron las demás sesiones de la cuenta (false solo si ni el servicio de sesiones ni la base lo permitieron). */
  otherSessionsRevoked: z.boolean(),
})
export type EmailChangeConfirmed = z.infer<typeof emailChangeConfirmedSchema>
