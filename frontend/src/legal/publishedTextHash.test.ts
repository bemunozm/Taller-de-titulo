// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { stripLawyerNotesFromSource } from './markdown/stripNotes'
import { TERMS_VERSION } from './legalVersions'

// Evidencia: cada versión publicada de la política y de los términos queda fijada por el hash de su texto
// (`contracts/resident-onboarding.json` → `onboarding.publishedTextSha256`).
interface Contract {
  onboarding: { publishedTextSha256: { privacyPolicy: Record<string, string>; terms: Record<string, string> } }
}

const contractPath = [
  resolve(process.cwd(), '..', 'contracts', 'resident-onboarding.json'),
  resolve(process.cwd(), 'contracts', 'resident-onboarding.json'),
].find((candidate) => existsSync(candidate))
if (!contractPath) throw new Error('No se encontró contracts/resident-onboarding.json')
const { publishedTextSha256 } = (JSON.parse(readFileSync(contractPath, 'utf8')) as Contract).onboarding

/** SHA-256 del .md sin las notas para revisión legal, antes de resolver marcadores y tokens, con \n como salto de línea. */
function hashOf(fileName: string): string {
  const source = readFileSync(resolve(process.cwd(), 'src', 'legal', 'documents', fileName), 'utf8')
  const text = stripLawyerNotesFromSource(source).replace(/\r\n?/g, '\n')
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('hash del texto publicado (evidencia de qué se aceptó)', () => {
  it.each([
    ['la política de privacidad', '01-politica-de-privacidad.md', PRIVACY_POLICY_VERSION, publishedTextSha256.privacyPolicy],
    ['los términos de uso', '02-terminos-y-condiciones-de-uso.md', TERMS_VERSION, publishedTextSha256.terms],
  ])('%s: el texto actual coincide con el hash fijado de su versión', (_name, fileName, version, hashes) => {
    expect(hashes[version], `falta el hash de la versión ${version} en contracts/resident-onboarding.json`).toBeDefined()
    expect(
      hashOf(fileName),
      `${fileName} cambió y su versión sigue siendo ${version}: cambiar el texto exige una versión nueva ` +
        '(subir la versión en el frontend y el backend, y registrar el hash nuevo en onboarding.publishedTextSha256).',
    ).toBe(hashes[version])
  })

  it('el hash es del texto sin notas: el mismo hash con saltos de línea de Windows', () => {
    const source = readFileSync(resolve(process.cwd(), 'src', 'legal', 'documents', '02-terminos-y-condiciones-de-uso.md'), 'utf8')
    const crlf = source.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n')
    const hash = createHash('sha256').update(stripLawyerNotesFromSource(crlf).replace(/\r\n?/g, '\n'), 'utf8').digest('hex')
    expect(hash).toBe(hashOf('02-terminos-y-condiciones-de-uso.md'))
  })
})
