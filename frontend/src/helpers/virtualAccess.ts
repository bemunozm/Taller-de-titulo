import { VISITOR_ACCESS_ROUTE } from '@/helpers/kiosk'

/** Pantalla de gestión del afiche del kiosco virtual (Configuración › Acceso por QR). */
export const VIRTUAL_ACCESS_PATH = '/settings/virtual-access'

/** Exclusivo del Administrador del condominio (no lo tiene el Conserje ni `digital-concierge.manage` solo). */
export const VIRTUAL_ACCESS_PERMISSION = 'digital-concierge.virtual-access'

export const VIRTUAL_ACCESS_TITLE = 'Acceso por QR'
export const VIRTUAL_ACCESS_DESCRIPTION = 'Afiche para que las visitas abran la puerta'

/**
 * Dirección que codifica el QR del afiche: el origen de la app abierta, sin dominios escritos a mano.
 * El token es base64url (solo `A-Z a-z 0-9 - _`); se codifica igual por si el servidor cambia.
 */
export function buildVisitorAccessUrl(origin: string, accessToken: string): string {
  return `${origin.replace(/\/+$/, '')}${VISITOR_ACCESS_ROUTE}/${encodeURIComponent(accessToken)}`
}

/** Nombre del archivo PNG del afiche, sin tildes ni símbolos. */
export function posterFilename(condominiumName: string): string {
  const slug = condominiumName
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `afiche-acceso-qr${slug ? `-${slug}` : ''}.png`
}

/**
 * Parte un nombre en hasta `maxLines` líneas de a lo más `maxChars` caracteres, cortando entre palabras.
 * Una palabra más larga que la línea se deja entera (el afiche reduce la letra para que quepa).
 */
export function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current === '' ? word : `${current} ${word}`
    if (candidate.length <= maxChars || current === '') {
      current = candidate
    } else {
      lines.push(current)
      current = word
    }
  }
  if (current !== '') lines.push(current)
  if (lines.length <= maxLines) return lines
  const head = lines.slice(0, maxLines - 1)
  return [...head, lines.slice(maxLines - 1).join(' ')]
}
