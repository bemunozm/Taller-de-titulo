import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'react-toastify'
import { playerMock } from '@/test/playerMock'
import { dragTo, tapAt, installEditorGeometry } from '@/test/editorGeometry'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { DirectionLine, GuardianFaceMode, GuardianZone } from '@/types/index'
import { GuardianSheet, type GuardianSheetCamera, type GuardianSheetTool } from './GuardianSheet'

const cameraApi = vi.hoisted(() => ({
  updateCameraGuardianZones: vi.fn(),
  updateCameraGuardianPassageLine: vi.fn(),
  updateCameraGuardianFace: vi.fn(),
}))
vi.mock('@/api/CameraAPI', () => cameraApi)
vi.mock('@/components/CameraPlayer', async () => await import('@/test/cameraPlayerMock'))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

installEditorGeometry()

const BASE: GuardianSheetCamera = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Acceso HD',
  location: 'Puerta de calle',
  mountPath: 'acceso-hd',
  enableGuardian: true,
  guardianZones: [],
  guardianPassageLine: null,
}

const TRIANGLE = [
  { x: 0.1, y: 0.1 },
  { x: 0.9, y: 0.1 },
  { x: 0.9, y: 0.9 },
]
const INTRUSION: GuardianZone = { points: TRIANGLE, type: 'intrusion' }
const SAVED_LINE: DirectionLine = { from: { x: 0.3, y: 0.6 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' }

interface Options {
  camera?: Partial<GuardianSheetCamera>
  canEdit?: boolean
  /** Con `cameras.enable-ia`; por defecto permite apagado y recorte (no comparar). */
  canEditFace?: boolean
  /** Niveles que la persona puede poner; pisa a `canEditFace`. */
  faceModes?: ReadonlyArray<GuardianFaceMode>
  faceFunctionEnabled?: boolean
  initialTool?: GuardianSheetTool
}

async function renderSheet({ camera, canEdit = true, canEditFace = canEdit, faceModes, faceFunctionEnabled, initialTool = 'zones' }: Options = {}) {
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const view = renderWithProviders(
    <GuardianSheet
      camera={{ ...BASE, ...camera }}
      canEdit={canEdit}
      faceModes={faceModes ?? (canEditFace ? ['off', 'bestshot'] : [])}
      faceFunctionEnabled={faceFunctionEnabled}
      initialTool={initialTool}
      open
      onClose={onClose}
      onSaved={onSaved}
    />,
  )
  await screen.findByRole('dialog', { name: 'Guardián' })
  return { ...view, onClose, onSaved, user: userEvent.setup() }
}

type User = ReturnType<typeof userEvent.setup>

async function drawZone(user: User) {
  const surface = await screen.findByTestId('editor-surface')
  tapAt(surface, 0.1, 0.1)
  tapAt(surface, 0.9, 0.1)
  tapAt(surface, 0.9, 0.9)
  await user.click(screen.getByRole('button', { name: 'Cerrar zona' }))
}

async function drawPassageLine(user: User) {
  await user.click(screen.getByRole('button', { name: /^(Dibujar|Editar) línea de paso$/ }))
  const surface = await screen.findByTestId('editor-surface')
  tapAt(surface, 0.3, 0.6)
  tapAt(surface, 0.7, 0.6)
}

const SAVE = { name: 'Guardar' }

beforeEach(() => {
  playerMock.status = 'live'
  cameraApi.updateCameraGuardianZones.mockResolvedValue(undefined)
  cameraApi.updateCameraGuardianPassageLine.mockResolvedValue(undefined)
  cameraApi.updateCameraGuardianFace.mockResolvedValue('bestshot')
})

describe('GuardianSheet: zonas y tipos', () => {
  it('abre con el título, la cámara y el estado de la imagen', async () => {
    await renderSheet()

    expect(screen.getByRole('dialog', { name: 'Guardián' })).toHaveAccessibleDescription('Acceso HD · Puerta de calle')
    expect(screen.getByText('Aún no hay zonas. Toca la imagen para marcar los puntos de la primera.')).toBeInTheDocument()
    expect(screen.getByText('En vivo')).toBeInTheDocument()
  })

  it('una zona nueva nace como intrusión y se guarda en el formato nuevo', async () => {
    const { user, onClose, onSaved } = await renderSheet()

    await drawZone(user)
    expect(screen.getByText('1. Intrusión')).toBeInTheDocument()
    expect(screen.getAllByText('Avisa a portería apenas una persona entra en la zona.').length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [INTRUSION]))
    expect(cameraApi.updateCameraGuardianPassageLine).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith('Guardado. La cámara usará la configuración nueva en menos de un minuto.')
  })

  it('"Agregar zona" explica cómo marcarla y se apaga al empezar', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [INTRUSION] } })

    await user.click(screen.getByRole('button', { name: 'Agregar zona' }))
    expect(screen.getByText(/Toca la imagen para marcar los puntos de la zona nueva/)).toBeInTheDocument()

    tapAt(await screen.findByTestId('editor-surface'), 0.1, 0.9)
    expect(screen.queryByText(/Toca la imagen para marcar los puntos de la zona nueva/)).not.toBeInTheDocument()
  })

  it('cada tipo se explica con su frase', async () => {
    await renderSheet({
      camera: {
        guardianZones: [
          { points: TRIANGLE, type: 'intrusion' },
          { points: TRIANGLE, type: 'loitering', loiterSeconds: 45 },
          { points: TRIANGLE, type: 'gate-safety' },
        ],
      },
    })

    expect(screen.getByText('1. Intrusión')).toBeInTheDocument()
    expect(screen.getByText('Avisa a portería apenas una persona entra en la zona.')).toBeInTheDocument()
    expect(screen.getByText('2. Merodeo')).toBeInTheDocument()
    expect(screen.getByText('Avisa si alguien se queda más de 45 segundos.')).toBeInTheDocument()
    expect(screen.getByText('3. Protege el portón')).toBeInTheDocument()
    expect(screen.getByText('No avisa. Mientras haya una persona en la zona, el portón no se abre solo por patente.')).toBeInTheDocument()
  })

  it('al elegir Merodeo aparecen los segundos (20 por defecto) y se guardan', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [INTRUSION] } })

    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Intrusión' }))
    await user.click(within(screen.getByRole('group', { name: 'Tipo de la zona 1' })).getByRole('button', { name: 'Merodeo' }))

    expect(screen.getByLabelText('Segundos en la zona')).toHaveValue('20')
    expect(screen.getByText('Avisa si alguien se queda más de 20 segundos.', { selector: 'p' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() =>
      expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 20 }]),
    )
  })

  it('los segundos válidos se aplican al escribir y la frase de la zona los usa', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 20 }] } })
    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Merodeo' }))
    const seconds = screen.getByLabelText('Segundos en la zona')

    await user.clear(seconds)
    await user.type(seconds, '90')

    expect(screen.getAllByText('Avisa si alguien se queda más de 90 segundos.').length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', SAVE))
    await waitFor(() =>
      expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 90 }]),
    )
  })

  it.each([['3', '4'], ['601', '999'], ['', ''], ['abc', 'x']])('muestra el límite en vez de corregir en silencio (%s)', async (text) => {
    const { user } = await renderSheet({ camera: { guardianZones: [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 20 }] } })
    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Merodeo' }))
    const seconds = screen.getByLabelText('Segundos en la zona')

    await user.clear(seconds)
    if (text) await user.type(seconds, text)

    expect(screen.getByText('El tiempo va de 5 a 600 segundos (10 minutos).')).toBeInTheDocument()
    expect(seconds).toBeInvalid()
    expect(seconds).toHaveValue(text)
  })

  it('con un tiempo inválido no guarda y lo dice', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 20 }] } })
    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Merodeo' }))
    const seconds = screen.getByLabelText('Segundos en la zona')
    await user.clear(seconds)
    await user.type(seconds, '2')

    await user.click(screen.getByRole('button', SAVE))

    expect(screen.getByRole('alert')).toHaveTextContent('Revisa el tiempo de merodeo')
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
  })

  it('volver a Intrusión no envía segundos', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 30 }] } })
    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Merodeo' }))

    await user.click(within(screen.getByRole('group', { name: 'Tipo de la zona 1' })).getByRole('button', { name: 'Intrusión' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [INTRUSION]))
  })

  it('"Protege el portón" no pide segundos y se guarda sin loiterSeconds, aunque venga de merodeo', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 30 }] } })
    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Merodeo' }))

    await user.click(within(screen.getByRole('group', { name: 'Tipo de la zona 1' })).getByRole('button', { name: 'Protege el portón' }))

    expect(screen.queryByLabelText('Segundos en la zona')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))
    await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [{ points: TRIANGLE, type: 'gate-safety' }]))
  })

  it('carga el formato legacy (arreglo de puntos) como intrusión', async () => {
    await renderSheet({ camera: { guardianZones: [TRIANGLE] } })

    expect(screen.getByText('1. Intrusión')).toBeInTheDocument()
  })

  it('cada tipo se dibuja con su color (rojo, ámbar y violeta)', async () => {
    await renderSheet({
      camera: {
        guardianZones: [
          { points: TRIANGLE, type: 'intrusion' },
          { points: TRIANGLE, type: 'loitering', loiterSeconds: 20 },
          { points: TRIANGLE, type: 'gate-safety' },
        ],
      },
    })

    const shapes = screen.getAllByTestId('zone-shape')
    expect(shapes.map((shape) => shape.getAttribute('data-zone-type'))).toEqual(['intrusion', 'loitering', 'gate-safety'])
    expect(shapes[0]?.style.fill).toContain('danger')
    expect(shapes[1]?.style.fill).toContain('warning')
    expect(shapes[2]?.style.fill).toBe('rgb(182, 156, 255)')
  })

  it('eliminar una zona no desordena el tipo de las demás y se puede deshacer', async () => {
    const { user } = await renderSheet({
      camera: {
        guardianZones: [
          { points: TRIANGLE, type: 'intrusion' },
          { points: TRIANGLE, type: 'loitering', loiterSeconds: 25 },
          { points: TRIANGLE, type: 'gate-safety' },
        ],
      },
    })

    await user.click(screen.getByRole('button', { name: 'Eliminar zona 1' }))
    expect(screen.getByText('1. Merodeo')).toBeInTheDocument()
    expect(screen.getByText('2. Protege el portón')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(screen.getByText('1. Intrusión')).toBeInTheDocument()
  })

  it('la zona elegida en la lista se resalta en el dibujo y en la lista', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [INTRUSION, { points: TRIANGLE, type: 'gate-safety' }] } })

    await user.click(screen.getByRole('button', { name: 'Elegir la zona 2: Protege el portón' }))

    expect(screen.getByRole('button', { name: 'Elegir la zona 2: Protege el portón' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Elegir la zona 1: Intrusión' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('group', { name: 'Tipo de la zona 2' })).toBeInTheDocument()
  })

  it('arrastrar un punto de la zona cambia lo que se guarda', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [INTRUSION] } })

    dragTo(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), 0.4, 0.3)
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() =>
      expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [
        { points: [{ x: 0.4, y: 0.3 }, TRIANGLE[1], TRIANGLE[2]], type: 'intrusion' },
      ]),
    )
  })

  it('guardar sin cambios no llama a nada, avisa y cierra', async () => {
    const { user, onClose } = await renderSheet({ camera: { guardianZones: [INTRUSION], guardianPassageLine: SAVED_LINE } })

    await user.click(screen.getByRole('button', SAVE))

    expect(toast.info).toHaveBeenCalledWith('No hay cambios para guardar')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
    expect(cameraApi.updateCameraGuardianPassageLine).not.toHaveBeenCalled()
  })
})

describe('GuardianSheet: línea de paso', () => {
  it('con initialTool="passage-line" abre en la herramienta de la línea', async () => {
    await renderSheet({ initialTool: 'passage-line' })

    expect(within(screen.getByRole('group', { name: 'Herramienta del dibujo' })).getByRole('button', { name: 'Línea de paso' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Invertir lado de afuera' })).toBeInTheDocument()
  })

  it('con initialTool="zones" abre en las zonas', async () => {
    await renderSheet({ initialTool: 'zones' })

    expect(within(screen.getByRole('group', { name: 'Herramienta del dibujo' })).getByRole('button', { name: 'Zonas' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('la explica en lenguaje simple: qué significa cruzar hacia cada lado', async () => {
    const { user } = await renderSheet()
    expect(screen.getByText('Sin línea de paso: en esta cámara no se registran las personas que entran o salen.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Dibujar línea de paso' }))

    expect(screen.getByText('Cruza hacia la flecha (afuera)')).toBeInTheDocument()
    expect(screen.getByText('Salió')).toBeInTheDocument()
    expect(screen.getByText('Cruza en sentido contrario (hacia adentro)')).toBeInTheDocument()
    expect(screen.getByText('Entró')).toBeInTheDocument()
    expect(screen.getByText(/La línea solo cuenta quién entra y quién sale/)).toBeInTheDocument()
  })

  it('dos toques dibujan la línea y se guarda solo la línea, sin tocar las zonas', async () => {
    const { user } = await renderSheet()

    await drawPassageLine(user)
    expect(screen.getByTestId('line-arrow-label')).toHaveTextContent('Afuera')
    expect(screen.getByTestId('line-inside-label')).toHaveTextContent('Adentro')
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledWith(BASE.id, SAVED_LINE))
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
  })

  it('"Invertir lado de afuera" cambia exitSide', async () => {
    const { user } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE }, initialTool: 'passage-line' })

    await user.click(screen.getByRole('button', { name: 'Invertir lado de afuera' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledWith(BASE.id, { ...SAVED_LINE, exitSide: 'right' }))
  })

  it('"Borrar línea" la quita y se guarda como null (desactiva el registro)', async () => {
    const { user } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE }, initialTool: 'passage-line' })

    await user.click(screen.getByRole('button', { name: 'Borrar línea' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledWith(BASE.id, null))
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
  })

  it('arranca con la línea guardada y se puede arrastrar un extremo', async () => {
    const { user } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE }, initialTool: 'passage-line' })

    dragTo(screen.getByRole('button', { name: /^Extremo 1/ }), 0.25, 0.65)
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() =>
      expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledWith(BASE.id, { ...SAVED_LINE, from: { x: 0.25, y: 0.65 } }),
    )
  })

  it('con el Guardián apagado avisa que la línea no contará personas hasta encenderlo', async () => {
    await renderSheet({ camera: { enableGuardian: false, guardianPassageLine: SAVED_LINE } })

    expect(screen.getByRole('note')).toHaveTextContent('El Guardián está apagado en esta cámara. La línea se guarda, pero no contará personas hasta que lo enciendas.')
  })

  it('con el Guardián apagado y una zona que protege el portón avisa que no está actuando', async () => {
    await renderSheet({ camera: { enableGuardian: false, guardianZones: [{ points: TRIANGLE, type: 'gate-safety' }] } })

    expect(screen.getByRole('note')).toHaveTextContent('la zona que protege el portón no está actuando')
  })

  it('con el Guardián encendido no muestra esos avisos', async () => {
    await renderSheet({ camera: { enableGuardian: true, guardianPassageLine: SAVED_LINE, guardianZones: [{ points: TRIANGLE, type: 'gate-safety' }] } })

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})

describe('GuardianSheet: guardado en dos llamadas', () => {
  it('zonas y línea juntas: dos llamadas, y se cierra solo si ambas funcionan', async () => {
    const { user, onClose } = await renderSheet()

    await drawZone(user)
    await drawPassageLine(user)
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledTimes(1)
    expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('zonas guardadas y línea rechazada: no se cierra, dice qué quedó y reintenta SOLO la línea', async () => {
    cameraApi.updateCameraGuardianPassageLine.mockRejectedValueOnce(new Error('Sin permiso para cambiar la cámara'))
    const { user, onClose, onSaved } = await renderSheet()
    await drawZone(user)
    await drawPassageLine(user)

    await user.click(screen.getByRole('button', SAVE))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Se guardó las zonas, pero no la línea de paso')
    expect(alert).toHaveTextContent('Sin permiso para cambiar la cámara')
    expect(alert).toHaveTextContent('Pulsa "Guardar" para reintentar solo la línea.')
    expect(onClose).not.toHaveBeenCalled()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()

    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledTimes(1)
    expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('línea guardada y zonas rechazadas: lo dice al revés y reintenta SOLO las zonas', async () => {
    cameraApi.updateCameraGuardianZones.mockRejectedValueOnce(new Error('Zonas inválidas'))
    const { user, onClose } = await renderSheet()
    await drawZone(user)
    await drawPassageLine(user)

    await user.click(screen.getByRole('button', SAVE))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Se guardó la línea de paso, pero no las zonas')
    expect(alert).toHaveTextContent('reintentar solo las zonas')
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledTimes(1)
    expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledTimes(2)
  })

  it('ambas fallan: dice que no se guardó nada y reintenta ambas', async () => {
    cameraApi.updateCameraGuardianZones.mockRejectedValueOnce(new Error('Falla A'))
    cameraApi.updateCameraGuardianPassageLine.mockRejectedValueOnce(new Error('Falla B'))
    const { user, onClose, onSaved } = await renderSheet()
    await drawZone(user)
    await drawPassageLine(user)

    await user.click(screen.getByRole('button', SAVE))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No se guardaron las zonas ni la línea de paso')
    expect(alert).toHaveTextContent('Falla A')
    expect(alert).toHaveTextContent('Falla B')
    expect(alert).not.toHaveTextContent('Se guardó')
    expect(onSaved).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledTimes(2)
    expect(cameraApi.updateCameraGuardianPassageLine).toHaveBeenCalledTimes(2)
  })

  it('un fallo de la línea sola mantiene abierta la hoja con el aviso a la vista y Guardar activo', async () => {
    cameraApi.updateCameraGuardianPassageLine.mockRejectedValue(new Error('Servidor caído'))
    const { user, onClose } = await renderSheet()
    await drawPassageLine(user)

    await user.click(screen.getByRole('button', SAVE))

    expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó la línea de paso')
    expect(screen.getByRole('alert')).toHaveTextContent('Servidor caído')
    expect(onClose).not.toHaveBeenCalled()
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
    expect(screen.getByRole('button', SAVE)).toBeEnabled()
  })

  it('un dibujo sin terminar no se guarda y lo dice', async () => {
    const { user } = await renderSheet()
    tapAt(await screen.findByTestId('editor-surface'), 0.2, 0.2)

    await user.click(screen.getByRole('button', SAVE))

    expect(screen.getByRole('alert')).toHaveTextContent('Tienes un dibujo sin terminar')
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
  })
})

describe('GuardianSheet: cambios sin guardar', () => {
  it('sin cambios no hay indicador y Cancelar cierra directo', async () => {
    const { user, onClose } = await renderSheet({ camera: { guardianZones: [INTRUSION] } })
    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('con cambios pregunta "¿Salir sin guardar?" con Seguir editando y Salir sin guardar', async () => {
    const { user, onClose } = await renderSheet()
    await drawZone(user)
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    const dialog = screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Seguir editando' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape y el botón de cerrar también preguntan', async () => {
    const { user, onClose } = await renderSheet()
    await drawZone(user)

    await user.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: 'Cerrar' })[0] as HTMLElement)
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('deshacer hasta lo guardado quita el indicador', async () => {
    const { user } = await renderSheet()
    await drawZone(user)

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))

    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()
  })
})

describe('GuardianSheet: solo lectura', () => {
  const guarded = { guardianZones: [INTRUSION, { points: TRIANGLE, type: 'gate-safety' as const }], guardianPassageLine: SAVED_LINE }

  it('se ve el dibujo y la lista sin botones de edición ni Guardar', async () => {
    await renderSheet({ canEdit: false, camera: guarded })

    expect(screen.getByText(/Solo lectura. No tienes permiso/)).toBeInTheDocument()
    expect(screen.getAllByTestId('zone-shape')).toHaveLength(2)
    expect(screen.getByTestId('line-shape')).toBeInTheDocument()
    expect(screen.getByText('1. Intrusión')).toBeInTheDocument()
    for (const name of ['Guardar', 'Agregar zona', 'Eliminar zona 1', 'Deshacer']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: /^Punto/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Tipo de la zona 1' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Cerrar' }).length).toBeGreaterThan(0)
  })

  it('los toques no dibujan y cerrar no pregunta', async () => {
    const { onClose } = await renderSheet({ canEdit: false, camera: guarded })

    tapAt(await screen.findByTestId('editor-surface'), 0.2, 0.9)
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('GuardianSheet: sin señal', () => {
  it('muestra las zonas guardadas sobre la cuadrícula, se pueden borrar pero no agregar', async () => {
    playerMock.status = 'failed'
    const { user } = await renderSheet({ camera: { guardianZones: [INTRUSION] } })

    expect(screen.getByTestId('offline-grid')).toBeInTheDocument()
    expect(screen.getByText('Sin señal')).toBeInTheDocument()
    tapAt(await screen.findByTestId('editor-surface'), 0.2, 0.9)
    expect(screen.getByTestId('editor-message')).toHaveTextContent('Sin video no se puede dibujar')
    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Eliminar zona 1' }))
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()
  })

  it('el motor de pulsaciones del editor sigue respondiendo a Ctrl+Z', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [INTRUSION] } })
    await user.click(screen.getByRole('button', { name: 'Eliminar zona 1' }))

    fireEvent.keyDown(await screen.findByTestId('editor-surface'), { key: 'z', ctrlKey: true })

    expect(screen.getByText('1. Intrusión')).toBeInTheDocument()
  })
})

describe('GuardianSheet: borrador de merodeo, guardado y datos nuevos', () => {
  const LOITERING: GuardianZone = { points: TRIANGLE, type: 'loitering', loiterSeconds: 20 }

  async function typeInvalidLoiter(user: User) {
    await user.click(screen.getByRole('button', { name: 'Elegir la zona 1: Merodeo' }))
    const seconds = screen.getByLabelText('Segundos en la zona')
    await user.clear(seconds)
    await user.type(seconds, '2')
  }

  it('un tiempo inválido no bloquea el guardado si su zona se elimina', async () => {
    const { user, onClose } = await renderSheet({ camera: { guardianZones: [LOITERING] } })
    await typeInvalidLoiter(user)
    expect(screen.getByText('El tiempo va de 5 a 600 segundos (10 minutos).')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Eliminar zona 1' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, []))
    expect(screen.queryByText('Revisa el tiempo de merodeo')).not.toBeInTheDocument()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('un tiempo inválido se descarta al cambiar la zona a otro tipo', async () => {
    const { user } = await renderSheet({ camera: { guardianZones: [LOITERING] } })
    await typeInvalidLoiter(user)

    await user.click(within(screen.getByRole('group', { name: 'Tipo de la zona 1' })).getByRole('button', { name: 'Intrusión' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledWith(BASE.id, [INTRUSION]))
  })

  it('mientras guarda el editor queda en solo lectura: no se dibuja ni hay herramientas', async () => {
    cameraApi.updateCameraGuardianZones.mockReturnValue(new Promise(() => undefined))
    const { user } = await renderSheet()
    await drawZone(user)
    const surface = await screen.findByTestId('editor-surface')

    await user.click(screen.getByRole('button', SAVE))

    expect(await screen.findByRole('button', { name: 'Guardando…' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Deshacer' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cerrar zona' })).not.toBeInTheDocument()
    tapAt(surface, 0.5, 0.5)
    expect(screen.getAllByTestId('zone-shape')).toHaveLength(1)
  })

  it('datos nuevos de la cámara mientras hay un dibujo a medio hacer no lo pisan', async () => {
    const onClose = vi.fn()
    const view = renderWithProviders(<GuardianSheet camera={{ ...BASE }} canEdit faceModes={['off', 'bestshot']} initialTool="zones" open onClose={onClose} />)
    const surface = await screen.findByTestId('editor-surface')
    tapAt(surface, 0.1, 0.1)
    tapAt(surface, 0.9, 0.1)
    tapAt(surface, 0.9, 0.9)

    view.rerender(
      <GuardianSheet
        camera={{ ...BASE, guardianZones: [{ points: TRIANGLE, type: 'loitering', loiterSeconds: 90 }], guardianPassageLine: SAVED_LINE }}
        canEdit
        faceModes={['off', 'bestshot']}
        initialTool="zones"
        open
        onClose={onClose}
      />,
    )

    // El trazado sigue ahí (se puede cerrar) y lo recién llegado no se coló en el editor.
    expect(screen.getByRole('button', { name: 'Cerrar zona' })).toBeEnabled()
    expect(screen.queryByTestId('zone-shape')).not.toBeInTheDocument()
    expect(screen.getByText('Aún no hay zonas. Toca la imagen para marcar los puntos de la primera.')).toBeInTheDocument()
  })
})

describe('GuardianSheet: rostro de quien cruza', () => {
  const GROUP = { name: 'Rostro de quien cruza' }
  const OFF = { name: /^Apagado/ }
  const BESTSHOT = { name: /^Guardar el mejor recorte/ }
  const COMPARE = { name: /^Comparar con rostros registrados \(en prueba\)/ }
  const NEEDS_PERMISSION = 'Necesitas permiso para administrar el registro de rostros.'
  const FUNCTION_OFF = 'El registro de rostros está apagado en esta instalación.'
  const COMPARE_NOTICE = /Se procesará el rostro de todas las personas que crucen por esta cámara, también de quienes no se registraron\. Asegúrate de tener un aviso visible en el acceso\./
  const ALL_MODES = ['off', 'bestshot', 'shadow'] as const

  it('es un grupo de opciones con las tres explicaciones y arranca en apagado', async () => {
    await renderSheet({ faceModes: ALL_MODES, faceFunctionEnabled: true })

    expect(screen.getByRole('radiogroup', GROUP)).toBeInTheDocument()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.getByRole('radio', OFF)).toBeChecked()
    expect(screen.getByRole('radio', OFF)).toHaveAccessibleDescription('No se guarda nada del rostro.')
    expect(screen.getByRole('radio', BESTSHOT)).toHaveAccessibleDescription(
      'Junto a la foto del paso se guarda un recorte del rostro, para revisar quién cruzó. No se compara con nadie.',
    )
    expect(screen.getByRole('radio', COMPARE)).toHaveAccessibleDescription(
      'Además compara el rostro de quien cruza con los residentes que registraron el suyo. El resultado solo lo ve la administración, no abre nada ni avisa a nadie.',
    )
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it.each([
    ['off', OFF],
    ['bestshot', BESTSHOT],
    ['shadow', COMPARE],
  ] as const)('parte del nivel real de la cámara: %s', async (mode, name) => {
    await renderSheet({ camera: { guardianFaceMode: mode }, faceModes: ALL_MODES, faceFunctionEnabled: true })

    expect(screen.getByRole('radio', name)).toBeChecked()
    expect(screen.getAllByRole('radio', { checked: true })).toHaveLength(1)
  })

  it('elegir el recorte y guardar envía solo bestshot, sin tocar zonas ni línea', async () => {
    const { user, onClose, onSaved } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE } })

    await user.click(screen.getByRole('radio', BESTSHOT))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianFace).toHaveBeenCalledWith(BASE.id, 'bestshot'))
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
    expect(cameraApi.updateCameraGuardianPassageLine).not.toHaveBeenCalled()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('apagar guarda off', async () => {
    const { user } = await renderSheet({ camera: { guardianFaceMode: 'bestshot', guardianPassageLine: SAVED_LINE } })

    await user.click(screen.getByRole('radio', OFF))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianFace).toHaveBeenCalledWith(BASE.id, 'off'))
  })

  it('las flechas pasan de una opción a otra y la eligen; Inicio y Fin van a los extremos', async () => {
    const { user } = await renderSheet({ faceModes: ALL_MODES, faceFunctionEnabled: true })

    screen.getByRole('radio', OFF).focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('radio', BESTSHOT)).toBeChecked()
    expect(screen.getByRole('radio', BESTSHOT)).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', COMPARE)).toBeChecked()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('radio', OFF)).toBeChecked()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('radio', COMPARE)).toBeChecked()
    await user.keyboard('{Home}')
    expect(screen.getByRole('radio', OFF)).toBeChecked()
    await user.keyboard('{End}')
    expect(screen.getByRole('radio', COMPARE)).toBeChecked()
  })

  it('solo la opción elegida entra en el orden de Tab', async () => {
    await renderSheet({ camera: { guardianFaceMode: 'bestshot' }, faceModes: ALL_MODES, faceFunctionEnabled: true })

    expect(screen.getByRole('radio', BESTSHOT)).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('radio', OFF)).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('radio', COMPARE)).toHaveAttribute('tabindex', '-1')
  })

  it('cambiarla cuenta como cambio sin guardar y volver atrás lo quita', async () => {
    const { user } = await renderSheet()

    await user.click(screen.getByRole('radio', BESTSHOT))
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(await screen.findByText('¿Salir sin guardar?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Seguir editando' }))

    await user.click(screen.getByRole('radio', OFF))
    await user.click(screen.getByRole('button', SAVE))
    expect(toast.info).toHaveBeenCalledWith('No hay cambios para guardar')
    expect(cameraApi.updateCameraGuardianFace).not.toHaveBeenCalled()
  })

  it('un fallo del guardado deja la hoja abierta, lo dice y reintenta solo el rostro', async () => {
    cameraApi.updateCameraGuardianFace.mockRejectedValueOnce(new Error('Sin conexión'))
    const { user, onClose } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE } })

    await user.click(screen.getByRole('radio', BESTSHOT))
    await user.click(screen.getByRole('button', SAVE))

    expect(await screen.findByText('No se guardó el rostro de quien cruza')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', SAVE))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCameraGuardianFace).toHaveBeenCalledTimes(2)
  })

  it('zonas guardadas y rostro rechazado: dice qué quedó y reintenta solo el rostro', async () => {
    cameraApi.updateCameraGuardianFace.mockRejectedValueOnce(new Error('Sin conexión'))
    const { user } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE } })

    await drawZone(user)
    await user.click(screen.getByRole('radio', BESTSHOT))
    await user.click(screen.getByRole('button', SAVE))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Se guardó las zonas, pero no el rostro de quien cruza')
    expect(alert).toHaveTextContent('Pulsa "Guardar" para reintentar solo el rostro.')
  })

  it('sin permiso de edición el grupo es de solo lectura y conserva el nivel', async () => {
    const { user } = await renderSheet({ canEdit: false, canEditFace: false, camera: { guardianFaceMode: 'bestshot' } })

    expect(screen.getByRole('radio', BESTSHOT)).toBeChecked()
    expect(screen.getByRole('radio', OFF)).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText(/ni el rostro de quien cruza por esta cámara/)).toBeInTheDocument()
    await user.click(screen.getByRole('radio', OFF))
    expect(screen.getByRole('radio', BESTSHOT)).toBeChecked()
  })

  it('sin cameras.enable-ia queda de solo lectura, lo explica y no llama a updateCameraGuardianFace', async () => {
    const { user } = await renderSheet({ canEdit: true, canEditFace: false, camera: { guardianPassageLine: SAVED_LINE } })

    expect(screen.getByText(/requiere el permiso para activar o desactivar la IA/)).toBeInTheDocument()
    await user.click(screen.getByRole('radio', BESTSHOT))
    expect(screen.getByRole('radio', OFF)).toBeChecked()
    await drawZone(user)
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCameraGuardianFace).not.toHaveBeenCalled()
  })

  it('con cameras.enable-ia se llama a updateCameraGuardianFace aunque falte cameras.update', async () => {
    const { user, onClose } = await renderSheet({ canEdit: false, canEditFace: true, camera: { guardianPassageLine: SAVED_LINE } })

    expect(screen.getByText(/Sí puedes cambiar el rostro de quien cruza/)).toBeInTheDocument()
    await user.click(screen.getByRole('radio', BESTSHOT))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraGuardianFace).toHaveBeenCalledWith(BASE.id, 'bestshot'))
    expect(cameraApi.updateCameraGuardianZones).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('con el Guardián apagado queda de solo lectura y lo explica', async () => {
    await renderSheet({ camera: { enableGuardian: false } })

    expect(screen.getByRole('radio', BESTSHOT)).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText('Enciende el Guardián en esta cámara para cambiar el rostro de quien cruza.')).toBeInTheDocument()
  })

  it('con el Guardián encendido no muestra ese aviso', async () => {
    await renderSheet()

    expect(screen.queryByText(/Enciende el Guardián en esta cámara para cambiar/)).not.toBeInTheDocument()
  })

  it('con el recorte y sin línea de paso avisa que no habrá fotos del rostro', async () => {
    const { user } = await renderSheet()

    expect(screen.queryByText(/no habrá fotos del rostro/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', BESTSHOT))

    expect(screen.getByText('Sin una línea de paso no se registran pasos, así que no habrá fotos del rostro.')).toBeInTheDocument()
  })

  describe('comparar con rostros registrados', () => {
    it('sin biometrics.manage se ve deshabilitada con el motivo y no se puede elegir', async () => {
      const { user } = await renderSheet({ faceModes: ['off', 'bestshot'], faceFunctionEnabled: true })

      const compare = screen.getByRole('radio', COMPARE)
      expect(compare).toHaveAttribute('aria-disabled', 'true')
      expect(compare).toHaveAccessibleDescription(expect.stringContaining(NEEDS_PERMISSION))
      await user.click(compare)
      expect(screen.getByRole('radio', OFF)).toBeChecked()
      expect(screen.queryByText(COMPARE_NOTICE)).not.toBeInTheDocument()
    })

    it('con la función de rostro apagada se ve deshabilitada con el motivo', async () => {
      const { user } = await renderSheet({ faceModes: ALL_MODES, faceFunctionEnabled: false })

      const compare = screen.getByRole('radio', COMPARE)
      expect(compare).toHaveAttribute('aria-disabled', 'true')
      expect(compare).toHaveAccessibleDescription(expect.stringContaining(FUNCTION_OFF))
      await user.click(compare)
      expect(screen.getByRole('radio', OFF)).toBeChecked()
    })

    it('las flechas saltan la opción deshabilitada', async () => {
      const { user } = await renderSheet({ faceModes: ['off', 'bestshot'], faceFunctionEnabled: true })

      screen.getByRole('radio', OFF).focus()
      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(screen.getByRole('radio', OFF)).toBeChecked()
    })

    it('con todo en orden se elige, avisa antes de guardar y envía shadow', async () => {
      const { user, onClose } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE }, faceModes: ALL_MODES, faceFunctionEnabled: true })

      expect(screen.queryByText(COMPARE_NOTICE)).not.toBeInTheDocument()
      await user.click(screen.getByRole('radio', COMPARE))
      expect(screen.getByRole('radio', COMPARE)).toBeChecked()
      expect(screen.getByText(COMPARE_NOTICE)).toBeInTheDocument()
      expect(cameraApi.updateCameraGuardianFace).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', SAVE))
      await waitFor(() => expect(cameraApi.updateCameraGuardianFace).toHaveBeenCalledWith(BASE.id, 'shadow'))
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    })

    it('el aviso se va al volver a otro nivel', async () => {
      const { user } = await renderSheet({ faceModes: ALL_MODES, faceFunctionEnabled: true })

      await user.click(screen.getByRole('radio', COMPARE))
      expect(screen.getByText(COMPARE_NOTICE)).toBeInTheDocument()
      await user.click(screen.getByRole('radio', BESTSHOT))
      expect(screen.queryByText(COMPARE_NOTICE)).not.toBeInTheDocument()
    })

    it('con comparar y sin línea de paso avisa que no habrá fotos ni comparación', async () => {
      const { user } = await renderSheet({ faceModes: ALL_MODES, faceFunctionEnabled: true })

      await user.click(screen.getByRole('radio', COMPARE))
      expect(screen.getByText('Sin una línea de paso no se registran pasos, así que no habrá fotos del rostro ni comparación.')).toBeInTheDocument()
    })

    it('una cámara ya en shadow que la persona no puede elegir se ve elegida, con el motivo, sin aviso de "primera vez"', async () => {
      await renderSheet({ camera: { guardianFaceMode: 'shadow' }, faceModes: ['off', 'bestshot'], faceFunctionEnabled: true })

      expect(screen.getByRole('radio', COMPARE)).toBeChecked()
      expect(screen.getByRole('radio', COMPARE)).toHaveAccessibleDescription(expect.stringContaining(NEEDS_PERMISSION))
      expect(screen.queryByText(COMPARE_NOTICE)).not.toBeInTheDocument()
    })

    it('guardar otros campos NO cambia el nivel shadow de la cámara', async () => {
      const { user, onClose } = await renderSheet({ camera: { guardianFaceMode: 'shadow' }, faceModes: ['off', 'bestshot'], faceFunctionEnabled: false })

      await drawZone(user)
      await user.click(screen.getByRole('button', SAVE))

      await waitFor(() => expect(cameraApi.updateCameraGuardianZones).toHaveBeenCalledTimes(1))
      expect(cameraApi.updateCameraGuardianFace).not.toHaveBeenCalled()
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    })

    it('una cámara en shadow, sin cambiar el nivel, no pide guardar el rostro', async () => {
      const { user } = await renderSheet({ camera: { guardianFaceMode: 'shadow' }, faceModes: ALL_MODES, faceFunctionEnabled: true })

      await user.click(screen.getByRole('button', SAVE))
      expect(toast.info).toHaveBeenCalledWith('No hay cambios para guardar')
      expect(cameraApi.updateCameraGuardianFace).not.toHaveBeenCalled()
    })

    it('bajar de shadow a un nivel menor sí se guarda', async () => {
      const { user } = await renderSheet({ camera: { guardianFaceMode: 'shadow', guardianPassageLine: SAVED_LINE }, faceModes: ['off', 'bestshot'], faceFunctionEnabled: true })

      await user.click(screen.getByRole('radio', BESTSHOT))
      await user.click(screen.getByRole('button', SAVE))

      await waitFor(() => expect(cameraApi.updateCameraGuardianFace).toHaveBeenCalledWith(BASE.id, 'bestshot'))
    })

    it('un 403 del servidor lo explica en español, deshabilita la opción y no cierra la hoja', async () => {
      cameraApi.updateCameraGuardianFace.mockRejectedValueOnce(new ApiError('Forbidden resource', 403))
      const { user, onClose } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE }, faceModes: ALL_MODES, faceFunctionEnabled: true })

      await user.click(screen.getByRole('radio', COMPARE))
      await user.click(screen.getByRole('button', SAVE))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('No se guardó el rostro de quien cruza')
      expect(alert).toHaveTextContent(NEEDS_PERMISSION)
      expect(alert).not.toHaveTextContent('Forbidden')
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByRole('radio', COMPARE)).toHaveAccessibleDescription(expect.stringContaining(NEEDS_PERMISSION))
    })

    it('un 409 del servidor dice que el registro de rostros está apagado, sin el nombre de la variable', async () => {
      cameraApi.updateCameraGuardianFace.mockRejectedValueOnce(
        new ApiError('El reconocimiento facial está apagado en este sistema (FACE_ENROLLMENT_ENABLED): no se puede poner el rostro del Guardián en modo sombra.', 409),
      )
      const { user, onClose } = await renderSheet({ camera: { guardianPassageLine: SAVED_LINE }, faceModes: ALL_MODES })

      await user.click(screen.getByRole('radio', COMPARE))
      await user.click(screen.getByRole('button', SAVE))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(FUNCTION_OFF)
      expect(alert).not.toHaveTextContent('FACE_ENROLLMENT_ENABLED')
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByRole('radio', COMPARE)).toHaveAccessibleDescription(expect.stringContaining(FUNCTION_OFF))
    })
  })
})
