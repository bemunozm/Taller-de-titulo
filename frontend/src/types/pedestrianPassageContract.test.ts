import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cameraSchema, passageLineSchema } from './index'
import {
  PASSAGE_ENTRY_EXIT,
  parsePedestrianPassage,
  parsePedestrianPassageListItem,
  parsePedestrianPassagePage,
  parsePedestrianPassageStats,
} from './pedestrianPassage'

// Contrato compartido con el backend y el worker: contracts/pedestrian-passage.json.
interface Contract {
  passageLine: { example: unknown }
  ingest: { directions: string[] }
  read: { listItem: Record<string, unknown> }
}

// vitest corre con cwd = frontend/ (o la raíz del repo si se lanza desde allí).
const contractPath = [
  resolve(process.cwd(), '..', 'contracts', 'pedestrian-passage.json'),
  resolve(process.cwd(), 'contracts', 'pedestrian-passage.json'),
].find((candidate) => existsSync(candidate))
if (!contractPath) throw new Error('No se encontró contracts/pedestrian-passage.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as Contract

describe('contrato de la bitácora peatonal (zod del frontend)', () => {
  it('read.listItem se lee completo, sin perder campos', () => {
    const item = parsePedestrianPassageListItem(contract.read.listItem)

    // `hasSnapshot` lo define contracts/media-storage.json; este contrato aún no lo lista.
    expect(item).toMatchObject(contract.read.listItem)
    expect(typeof item?.hasSnapshot).toBe('boolean')
  })

  it('read.listItem entra al listado paginado y al detalle (con foto o sin ella)', () => {
    const page = parsePedestrianPassagePage({ items: [contract.read.listItem], total: 1 })
    expect(page.total).toBe(1)
    expect(page.items[0]).toMatchObject(contract.read.listItem)

    expect(parsePedestrianPassage({ ...contract.read.listItem, hasSnapshot: true })?.hasSnapshot).toBe(true)
    expect(parsePedestrianPassage({ ...contract.read.listItem, hasSnapshot: false })?.hasSnapshot).toBe(false)
    // Sin flag (backend aún sin actualizar) o con la foto antigua en base64: sin foto.
    expect(parsePedestrianPassage({ ...contract.read.listItem, snapshotJpegB64: '/9j/4AAQ' })).toMatchObject({
      hasSnapshot: false,
    })
  })

  it('el listado conserva hasSnapshot por fila: true, false y ausente (= sin foto)', () => {
    const base = contract.read.listItem
    const page = parsePedestrianPassagePage({
      items: [{ ...base, id: 'con', hasSnapshot: true }, { ...base, id: 'sin', hasSnapshot: false }, { ...base, id: 'viejo', hasSnapshot: undefined }],
      total: 3,
    })
    expect(page.items.map((item) => [item.id, item.hasSnapshot])).toEqual([['con', true], ['sin', false], ['viejo', false]])
  })

  it('las direcciones del frontend son exactamente las del contrato', () => {
    expect([...PASSAGE_ENTRY_EXIT].sort()).toEqual([...contract.ingest.directions].sort())
  })

  it('passageLine.example es una línea válida para escribir y para leer en la cámara', () => {
    expect(passageLineSchema.safeParse(contract.passageLine.example).success).toBe(true)

    const camera = cameraSchema.safeParse({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Acceso HD',
      guardianPassageLine: contract.passageLine.example,
    })
    expect(camera.success).toBe(true)
    expect(camera.success && camera.data.guardianPassageLine).toEqual(contract.passageLine.example)
  })

  it('guardianPassageLine admite null y ausencia (cámara sin bitácora)', () => {
    const base = { id: '11111111-1111-4111-8111-111111111111', name: 'Acceso HD' }

    expect(cameraSchema.safeParse({ ...base, guardianPassageLine: null }).success).toBe(true)
    expect(cameraSchema.safeParse(base).success).toBe(true)
  })

  it('la línea se escribe con las reglas del contrato: largo mínimo y coordenadas en 0-1', () => {
    const line = contract.passageLine.example as { from: { x: number; y: number }; to: { x: number; y: number } }

    expect(passageLineSchema.safeParse({ ...line, to: { x: line.from.x + 0.01, y: line.from.y } }).success).toBe(false)
    expect(passageLineSchema.safeParse({ ...line, to: { x: 1.2, y: 0.5 } }).success).toBe(false)
    expect(passageLineSchema.safeParse({ ...line, exitSide: 'up' }).success).toBe(false)
  })
})

describe('lectura tolerante de la bitácora peatonal', () => {
  it('descarta filas sin id o con un sentido desconocido, y no inventa direcciones', () => {
    const page = parsePedestrianPassagePage({
      items: [
        contract.read.listItem,
        { ...contract.read.listItem, id: '' },
        { ...contract.read.listItem, id: 'otro', direction: 'sideways' },
      ],
      total: 3,
    })

    expect(page.items).toHaveLength(1)
    // El total del servidor se respeta aunque se hayan descartado filas.
    expect(page.total).toBe(3)
  })

  it('un total ausente o menor que las filas se reemplaza por la cantidad de filas; un arreglo suelto es una página', () => {
    expect(parsePedestrianPassagePage({ items: [contract.read.listItem] }).total).toBe(1)
    expect(parsePedestrianPassagePage({ items: [contract.read.listItem], total: 0 }).total).toBe(1)
    const loose = parsePedestrianPassagePage([contract.read.listItem])
    expect(loose.total).toBe(1)
    expect(loose.items).toHaveLength(1)
    expect(parsePedestrianPassagePage(null)).toEqual({ items: [], total: 0 })
  })

  it('los contadores exigen entries y exits numéricos', () => {
    expect(parsePedestrianPassageStats({ entries: 4, exits: 2 })).toEqual({ entries: 4, exits: 2 })
    expect(parsePedestrianPassageStats({ entries: 4 })).toBeNull()
    expect(parsePedestrianPassageStats({ entries: '4', exits: 2 })).toBeNull()
    expect(parsePedestrianPassageStats(null)).toBeNull()
  })
})
