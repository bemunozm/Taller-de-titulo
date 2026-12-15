// @vitest-environment node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  anomalySnapshotPath,
  faceEnrollmentImagePath,
  hasPlateImage,
  pedestrianPassageSnapshotPath,
  plateCropPath,
  plateFramePath,
  profilePicturePath,
} from './mediaPaths'

// Contrato compartido con el backend y el worker: contracts/media-storage.json (sección `read`).
interface MediaContract {
  read: {
    anomaly: { flag: string; endpoint: string }
    pedestrianPassage: { flag: string; endpoint: string }
    plateDetection: { flags: string[]; endpoints: string[] }
    profilePicture: { flag: string; endpoint: string }
  }
}

// vitest corre con cwd = frontend/ (o la raíz del repo si se lanza desde allí).
const contractPath = [
  resolve(process.cwd(), '..', 'contracts', 'media-storage.json'),
  resolve(process.cwd(), 'contracts', 'media-storage.json'),
].find((candidate) => existsSync(candidate))
if (!contractPath) throw new Error('No se encontró contracts/media-storage.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as MediaContract

/** `GET /anomalies/:id/snapshot` con el id dado → `/anomalies/<id>/snapshot` (el cliente ya antepone /api/v1). */
function contractPathFor(endpoint: string, id: string): string {
  const [method, route] = endpoint.split(' ')
  expect(method).toBe('GET')
  return (route as string).replace(':id', id)
}

describe('faceEnrollmentImagePath', () => {
  it('ruta del recorte propio, con el id codificado', () => {
    expect(faceEnrollmentImagePath({ id: 'abc-123' })).toBe('/biometrics/me/enrollments/abc-123/image')
    expect(faceEnrollmentImagePath({ id: 'a/b' })).toBe('/biometrics/me/enrollments/a%2Fb/image')
  })

  it('sin toma no hay ruta', () => {
    expect(faceEnrollmentImagePath(null)).toBeNull()
    expect(faceEnrollmentImagePath(undefined)).toBeNull()
  })
})

describe('rutas de imágenes (contracts/media-storage.json)', () => {
  it('anomalía: flag hasSnapshot → GET /anomalies/:id/snapshot', () => {
    expect(contract.read.anomaly.flag).toBe('hasSnapshot')
    expect(anomalySnapshotPath({ id: 'abc', hasSnapshot: true })).toBe(contractPathFor(contract.read.anomaly.endpoint, 'abc'))
  })

  it('paso peatonal: flag hasSnapshot → GET /pedestrian-passages/:id/snapshot', () => {
    expect(contract.read.pedestrianPassage.flag).toBe('hasSnapshot')
    expect(pedestrianPassageSnapshotPath({ id: 'abc', hasSnapshot: true })).toBe(
      contractPathFor(contract.read.pedestrianPassage.endpoint, 'abc'),
    )
  })

  it('patente: flags hasCrop y hasFrame → /crop y /frame', () => {
    expect(contract.read.plateDetection.flags).toEqual(['hasCrop', 'hasFrame'])
    const [cropEndpoint, frameEndpoint] = contract.read.plateDetection.endpoints as [string, string]
    expect(plateCropPath({ id: 'abc', hasCrop: true })).toBe(contractPathFor(cropEndpoint, 'abc'))
    expect(plateFramePath({ id: 'abc', hasFrame: true })).toBe(contractPathFor(frameEndpoint, 'abc'))
  })

  it('perfil: flag hasProfilePicture → GET /users/:id/profile-picture', () => {
    expect(contract.read.profilePicture.flag).toBe('hasProfilePicture')
    expect(profilePicturePath({ id: 'abc', hasProfilePicture: true })).toBe(
      contractPathFor(contract.read.profilePicture.endpoint, 'abc'),
    )
  })

  it('sin flag (false, null, ausente) no hay ruta: nunca se pide una imagen que no existe', () => {
    expect(anomalySnapshotPath({ id: 'a', hasSnapshot: false })).toBeNull()
    expect(anomalySnapshotPath({ id: 'a' })).toBeNull()
    expect(anomalySnapshotPath(null)).toBeNull()
    expect(pedestrianPassageSnapshotPath({ id: 'a', hasSnapshot: null })).toBeNull()
    expect(plateCropPath({ id: 'a', hasFrame: true })).toBeNull()
    expect(plateFramePath({ id: 'a', hasCrop: true })).toBeNull()
    expect(profilePicturePath({ id: 'a', hasProfilePicture: false })).toBeNull()
    expect(profilePicturePath(undefined)).toBeNull()
  })

  it('el id va escapado en la ruta', () => {
    expect(anomalySnapshotPath({ id: '../users/1', hasSnapshot: true })).toBe('/anomalies/..%2Fusers%2F1/snapshot')
  })

  it('hasPlateImage: basta el recorte o el cuadro', () => {
    expect(hasPlateImage({ id: 'a', hasCrop: true })).toBe(true)
    expect(hasPlateImage({ id: 'a', hasFrame: true })).toBe(true)
    expect(hasPlateImage({ id: 'a' })).toBe(false)
    expect(hasPlateImage(null)).toBe(false)
  })
})

describe('el frontend ya no maneja imágenes en base64 ni rutas de imagen', () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) return sourceFiles(full)
      return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : []
    })
  }

  // Código de producción (sin tests): ningún rastro del manejo viejo.
  const FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
    ['data URL de imagen', /data:image\//],
    ['base64 de imagen en el JSON (snapshotJpegB64 / snapshot_jpeg_b64 / full_frame_jpeg_b64)', /snapshotJpegB64|snapshot_jpeg_b64|full_frame_jpeg_b64/],
    ['ruta del cuadro en disco o URL (full_frame_path / fullFramePath)', /full_frame_path|fullFramePath/],
    ['helpers eliminados (toJpegDataUrl / toSnapshotDataUrl / resolveDetectionImage)', /toJpegDataUrl|toSnapshotDataUrl|resolveDetectionImage/],
    ['URL de foto de perfil (profilePicture)', /\bprofilePicture\b/],
    ['Cloudinary', /cloudinary/i],
  ]

  /** Código sin comentarios: los comentarios pueden nombrar los campos antiguos para explicar que se ignoran. */
  function withoutComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  }

  it.each(FORBIDDEN)('ningún archivo de src/ usa: %s', (_label, pattern) => {
    const offenders = sourceFiles(resolve(process.cwd(), 'src')).filter((file) =>
      pattern.test(withoutComments(readFileSync(file, 'utf8'))),
    )

    expect(offenders.map((file) => file.replace(process.cwd(), ''))).toEqual([])
  })
})
