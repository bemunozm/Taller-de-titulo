import { buildAuditSentence, type SentencePart } from '@/helpers/auditSentence'
import type { AuditLogRow } from '@/types/audit'

/** `Carla Rojas · Conserje`; sin persona, `El sistema`. */
export function describeAuditActor(log: AuditLogRow): string {
  const name = log.user?.name?.trim()
  if (!name) return 'El sistema'
  const role = log.actorRoles[0]
  return role ? `${name} · ${role}` : name
}

export interface HomeChangeSentence {
  parts: SentencePart[]
  failed: boolean
}

/**
 * La frase de Auditoría sin el sujeto: la fila de Inicio ya dice quién fue en su segunda línea
 * ("Abrió el portón a mano" / "Carla Rojas · Conserje"). Las frases que no empiezan con el actor
 * ("Alguien intentó entrar...") quedan como están.
 */
export function buildChangeSentence(log: AuditLogRow): HomeChangeSentence {
  const sentence = buildAuditSentence(log)
  const actor = log.user?.name?.trim() || 'El sistema'
  const [first, space, ...rest] = sentence.parts
  if (first?.strong && first.text === actor && space?.text === ' ' && rest.length > 0) {
    const [head, ...tail] = rest
    const text = head.text.charAt(0).toUpperCase() + head.text.slice(1)
    return { parts: [{ ...head, text }, ...tail], failed: sentence.failed }
  }
  return { parts: sentence.parts, failed: sentence.failed }
}
