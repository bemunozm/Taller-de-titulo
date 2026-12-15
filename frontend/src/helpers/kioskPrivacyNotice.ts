import { getLegalParties } from '@/legal/legalConfig'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'

/** Respaldo cuando la comunidad o su correo aún no están configurados (ver `VITE_LEGAL_PARTIES`). */
const RESPONSIBLE_FALLBACK = 'Responsable: la comunidad de copropietarios del condominio.'
const RIGHTS_FALLBACK = 'Pide tus derechos a la administración.'

/**
 * Aviso previo al micrófono del kiosko (`06-avisos-y-carteles.md` §C.1), por oraciones: el kiosko muestra un
 * ícono por cada una. Las tres primeras son fijas; la cuarta nombra al responsable y el correo de derechos con
 * los datos configurados. Se lee en cada llamada para que un cambio de env aplique.
 */
export function getKioskPrivacyNoticeParts(env: Record<string, unknown> = import.meta.env): readonly [string, string, string, string] {
  const parties = getLegalParties(env)
  const community = parties.COMUNIDAD_NOMBRE
  const email = parties.CORREO_PRIVACIDAD
  const responsible = community ? `Responsable: Comunidad ${community}.` : RESPONSIBLE_FALLBACK
  const rights = email ? `Tus derechos: ${email}.` : RIGHTS_FALLBACK
  return [
    'Sofía es una asistente de inteligencia artificial, no una persona. Si lo prefieres, puedes pedir hablar con la conserjería.',
    'Para gestionar tu visita, tu voz se procesa en tiempo real con un proveedor de IA en Estados Unidos (OpenAI). El audio no se guarda.',
    `Registramos tu nombre, RUT, teléfono, patente y motivo, y se los avisamos al residente que visitas. Se conservan ${RETENTION_DAYS.visits} días.`,
    `${responsible} ${rights}`,
  ]
}

export function getKioskPrivacyNotice(env: Record<string, unknown> = import.meta.env): string {
  return getKioskPrivacyNoticeParts(env).join(' ')
}
