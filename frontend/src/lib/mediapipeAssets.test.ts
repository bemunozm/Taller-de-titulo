// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEDIAPIPE_ASSETS_FOLDER, MEDIAPIPE_VERSION } from './mediapipeAssets'

const root = process.cwd()
const readJson = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8')) as { version?: string; dependencies?: Record<string, string> }

describe('mediapipeAssets (generado por scripts/prepare-face-assets.mjs)', () => {
  it('la carpeta de los archivos lleva la versión y el hash del modelo versionado en vendor/', () => {
    const model = readFileSync(resolve(root, 'vendor', 'mediapipe', 'face_landmarker.task'))
    const digest = createHash('sha256').update(model).digest('hex')
    expect(digest).toBe('64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff')
    expect(model.length).toBe(3_758_596)
    expect(MEDIAPIPE_ASSETS_FOLDER).toBe(`${MEDIAPIPE_VERSION}-${digest.slice(0, 8)}`)
  })

  it('la versión es la que fija package.json y la que está instalada', () => {
    expect(readJson('package.json').dependencies?.['@mediapipe/tasks-vision']).toBe(MEDIAPIPE_VERSION)
    expect(readJson('node_modules/@mediapipe/tasks-vision/package.json').version).toBe(MEDIAPIPE_VERSION)
  })
})
