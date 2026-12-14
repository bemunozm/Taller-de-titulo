import { AI_PROVIDER_ABUSE_LOG_DAYS, R2_IMAGE_LIFECYCLE_DAYS, RETENTION_DAYS, RIGHTS_RESPONSE_DAYS } from '@/helpers/privacyPolicy'

/**
 * Números de los textos legales que deben coincidir con el backend. Los `.md` no los repiten: escriben
 * `{{retention.images}}` y aquí se resuelven, así que hay un solo lugar que cambiar (`helpers/privacyPolicy.ts`).
 */
export const LEGAL_TOKENS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(Object.entries(RETENTION_DAYS).map(([key, days]) => [`retention.${key}`, days])),
  aiAbuseLogDays: AI_PROVIDER_ABUSE_LOG_DAYS,
  rightsResponseDays: RIGHTS_RESPONSE_DAYS,
  r2LifecycleDays: R2_IMAGE_LIFECYCLE_DAYS,
}

const TOKEN_PATTERN = /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g

export class UnknownLegalTokenError extends Error {
  readonly token: string

  constructor(token: string) {
    super(`Token legal desconocido: {{${token}}}`)
    this.name = 'UnknownLegalTokenError'
    this.token = token
  }
}

/** Todos los `{{token}}` de un texto, en orden y sin repetir. */
export function findLegalTokens(source: string): string[] {
  return [...new Set([...source.matchAll(TOKEN_PATTERN)].map((match) => match[1]))]
}

interface ApplyTokensOptions {
  /**
   * `true` (desarrollo y tests): un token desconocido lanza `UnknownLegalTokenError`.
   * `false` (producción): se pinta un guion largo y la página no se cae; un test impide que llegue a producción.
   */
  strict?: boolean
}

/** Reemplaza cada `{{token}}` por su número. */
export function applyLegalTokens(source: string, { strict = !import.meta.env.PROD }: ApplyTokensOptions = {}): string {
  return source.replace(TOKEN_PATTERN, (_match, token: string) => {
    const value = Object.hasOwn(LEGAL_TOKENS, token) ? LEGAL_TOKENS[token] : undefined
    if (value === undefined) {
      if (strict) {
        throw new UnknownLegalTokenError(token)
      }
      return '—'
    }
    return String(value)
  })
}
