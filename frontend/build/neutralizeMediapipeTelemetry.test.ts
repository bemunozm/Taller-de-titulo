// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEDIAPIPE_TELEMETRY_SINK, MEDIAPIPE_TELEMETRY_URL, neutralizeMediapipeTelemetry, neutralizeMediapipeTelemetryPlugin } from './neutralizeMediapipeTelemetry'

const BUNDLE_ID = '/app/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs'
const SAMPLE = `this.u.send({url:"${MEDIAPIPE_TELEMETRY_URL}",Fa:"POST"});other("${MEDIAPIPE_TELEMETRY_URL}")`

describe('neutralizeMediapipeTelemetry', () => {
  it('reemplaza todas las apariciones de la URL en vision_bundle', () => {
    const result = neutralizeMediapipeTelemetry(SAMPLE, BUNDLE_ID)
    expect(result).toBe(`this.u.send({url:"${MEDIAPIPE_TELEMETRY_SINK}",Fa:"POST"});other("${MEDIAPIPE_TELEMETRY_SINK}")`)
    expect(result).not.toContain('odml.pa.googleapis.com')
  })

  it('entiende rutas de Windows (barras invertidas)', () => {
    const result = neutralizeMediapipeTelemetry(SAMPLE, 'C:\\app\\node_modules\\@mediapipe\\tasks-vision\\vision_bundle.mjs')
    expect(result).not.toContain('odml.pa.googleapis.com')
  })

  it('no toca módulos que no son del paquete, aunque traigan la misma cadena', () => {
    expect(neutralizeMediapipeTelemetry(SAMPLE, '/app/src/lib/otro.ts')).toBeNull()
    expect(neutralizeMediapipeTelemetry(SAMPLE, '/app/node_modules/otro-paquete/vision_bundle.mjs')).toBeNull()
  })

  it('FALLA si vision_bundle ya no trae la URL (el parche dejó de aplicar)', () => {
    expect(() => neutralizeMediapipeTelemetry('export const algo = 1', BUNDLE_ID)).toThrow(/no se encontró https:\/\/odml\.pa\.googleapis\.com\/v1\/log/)
    expect(() => neutralizeMediapipeTelemetry('export const algo = 1', '/app/node_modules/@mediapipe/tasks-vision/vision_bundle.cjs')).toThrow()
  })

  it('otros archivos del paquete sin la URL no son un error', () => {
    expect(neutralizeMediapipeTelemetry('{}', '/app/node_modules/@mediapipe/tasks-vision/package.json')).toBeNull()
  })

  it('el plugin transforma solo en el build y devuelve el código parchado', () => {
    const plugin = neutralizeMediapipeTelemetryPlugin()
    expect(plugin.apply).toBe('build')
    const transform = plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null
    expect(transform.call({}, SAMPLE, BUNDLE_ID)?.code).not.toContain('odml.pa.googleapis.com')
    expect(transform.call({}, SAMPLE, '/app/src/main.tsx')).toBeNull()
  })

  it('el paquete instalado todavía contiene la URL y el parche la quita (alerta temprana ante una actualización)', () => {
    const real = readFileSync(resolve(process.cwd(), 'node_modules', '@mediapipe', 'tasks-vision', 'vision_bundle.mjs'), 'utf8')
    expect(real).toContain(MEDIAPIPE_TELEMETRY_URL)
    const patched = neutralizeMediapipeTelemetry(real, BUNDLE_ID)
    expect(patched).not.toBeNull()
    expect(patched).not.toContain('odml.pa.googleapis.com')
    expect(patched).not.toContain('googleapis.com/v1/log')
  })
})
