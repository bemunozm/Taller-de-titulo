import { PROFILE_FACE_HASH } from '@/helpers/faceProfile'
import { PROFILE_PRIVACY_HASH } from '@/helpers/privacyPolicy'

/** Secciones de Mi perfil. Cada una vive en la URL como un hash (`/my-profile#seguridad`). */
export type ProfileSectionId = 'datos' | 'seguridad' | 'avisos' | 'privacidad' | 'reconocimiento'

export const PROFILE_PATH = '/my-profile'

/** Hashes que ya usan la política, los correos y los recordatorios de Inicio: no cambian. */
export const PROFILE_HASH: Record<ProfileSectionId, string> = {
  datos: '#datos',
  seguridad: '#seguridad',
  avisos: '#avisos',
  privacidad: PROFILE_PRIVACY_HASH,
  reconocimiento: PROFILE_FACE_HASH,
}

export const PROFILE_SECTION_TITLE: Record<ProfileSectionId, string> = {
  datos: 'Tus datos',
  seguridad: 'Seguridad',
  avisos: 'Avisos',
  // Estos dos nombres los citan el texto de la autorización del rostro y los correos: no se renombran.
  privacidad: 'Privacidad y mis datos',
  reconocimiento: 'Reconocimiento en el acceso',
}

export const PROFILE_SECTION_ORDER: ReadonlyArray<ProfileSectionId> = ['datos', 'seguridad', 'avisos', 'privacidad', 'reconocimiento']

/** La sección que nombra un hash (`#seguridad`), o `null` si está vacío o no es de Mi perfil. */
export function profileSectionFromHash(hash: string): ProfileSectionId | null {
  return PROFILE_SECTION_ORDER.find((id) => PROFILE_HASH[id] === hash) ?? null
}

/** Destino de una sección dentro de Mi perfil. */
export function profileSectionTo(id: ProfileSectionId): { pathname: string; hash: string } {
  return { pathname: PROFILE_PATH, hash: PROFILE_HASH[id] }
}
