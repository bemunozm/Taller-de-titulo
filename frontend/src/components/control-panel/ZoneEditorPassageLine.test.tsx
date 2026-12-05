import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'react-toastify'
import type { DirectionLine, GuardianZone } from '@/types/index'
import { ZoneEditor, type ZoneEditorProps } from './ZoneEditor'

// Mismo andamiaje que ZoneEditorDirectionLine.test.tsx: sin reproductor real y con geometría SVG
// identidad (1 px de pantalla = 1 unidad del viewBox de 1000, así clientX/1000 es la coordenada).
vi.mock('../CameraPlayer', () => ({ default: () => <video data-testid="video" /> }))

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

const CAMERA = { id: '11111111-1111-4111-8111-111111111111', name: 'Acceso HD', mountPath: 'acceso-hd' }
const TOOL_PASSAGE = 'Línea de paso'
const SAVE = /Fijar Precisión/

const ZONE: GuardianZone = {
  points: [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
  ],
  type: 'intrusion',
}
const SAVED_LINE: DirectionLine = { from: { x: 0.3, y: 0.6 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' }

beforeAll(() => {
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1920 })
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 1080 })
  Object.defineProperty(SVGSVGElement.prototype, 'createSVGPoint', {
    configurable: true,
    value: () => {
      const point = { x: 0, y: 0, matrixTransform: () => ({ x: point.x, y: point.y }) }
      return point
    },
  })
  Object.defineProperty(SVGSVGElement.prototype, 'getScreenCTM', {
    configurable: true,
    value: () => ({ inverse: () => ({}) }),
  })
})

beforeEach(() => {
  vi.clearAllMocks()
})

interface Handlers {
  onSaveZones: ReturnType<typeof vi.fn<(zones: GuardianZone[]) => Promise<void>>>
  onSavePassageLine: ReturnType<typeof vi.fn<(line: DirectionLine | null) => Promise<void>>>
  onClose: ReturnType<typeof vi.fn<() => void>>
}

function renderEditor(overrides: Partial<ZoneEditorProps> = {}): Handlers {
  const handlers: Handlers = {
    onSaveZones: vi.fn(async () => undefined),
    onSavePassageLine: vi.fn(async () => undefined),
    onClose: vi.fn(),
  }
  const props = {
    camera: CAMERA,
    initialZones: [],
    title: 'Perímetro',
    description: 'Descripción',
    tone: 'guardian',
    enablePassageLine: true,
    ...handlers,
    ...overrides,
  } as ZoneEditorProps
  render(<ZoneEditor {...props} />)
  return handlers
}

async function findCanvas(): Promise<SVGSVGElement> {
  await waitFor(() => expect(document.querySelector('svg.cursor-crosshair')).not.toBeNull(), { timeout: 3000 })
  return document.querySelector('svg.cursor-crosshair') as SVGSVGElement
}

function clickAt(canvas: SVGSVGElement, x: number, y: number) {
  fireEvent.click(canvas, { clientX: x, clientY: y })
}

function passageGroup(): Element | null {
  return document.querySelector('[data-testid="passage-line"]')
}

async function drawPassageLine(canvas: SVGSVGElement, user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: TOOL_PASSAGE }))
  clickAt(canvas, 300, 600)
  clickAt(canvas, 700, 600)
}

async function drawZone(canvas: SVGSVGElement) {
  clickAt(canvas, 100, 100)
  clickAt(canvas, 900, 100)
  clickAt(canvas, 900, 900)
  fireEvent.contextMenu(canvas)
}

describe('ZoneEditor Guardián: línea de paso (registro de personas)', () => {
  it('la explica en lenguaje simple: qué es, cuál lado es "afuera" y qué significa cruzar', () => {
    renderEditor()

    expect(screen.getByRole('heading', { name: 'Registro de personas' })).toBeInTheDocument()
    expect(screen.getByText(/Dibuja la línea sobre la puerta o el portón, de lado a lado/)).toBeInTheDocument()
    expect(screen.getByText(/No se identifica a nadie/)).toBeInTheDocument()
    expect(screen.getByText('La flecha celeste apunta hacia afuera del condominio:')).toBeInTheDocument()
    expect(screen.getByText('Cruza hacia donde apunta la flecha (afuera)')).toBeInTheDocument()
    expect(screen.getByText('Salió')).toBeInTheDocument()
    expect(screen.getByText('Cruza en sentido contrario (hacia adentro)')).toBeInTheDocument()
    expect(screen.getByText('Entró')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/Sin línea de paso: en esta cámara no se registran las personas/)
  })

  it('sin la prop, el Guardián no ofrece la herramienta (el flujo actual no cambia)', () => {
    renderEditor({ enablePassageLine: false })

    expect(screen.queryByRole('button', { name: TOOL_PASSAGE })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Registro de personas' })).not.toBeInTheDocument()
  })

  it('en el modo LPR la prop se ignora: sigue siendo la línea de dirección', () => {
    renderEditor({ tone: 'lpr', enablePassageLine: true, enableDirectionLine: true, onSave: vi.fn(async () => undefined), onSaveZones: undefined, onSavePassageLine: undefined } as Partial<ZoneEditorProps>)

    expect(screen.getByRole('heading', { name: 'Línea de dirección' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: TOOL_PASSAGE })).not.toBeInTheDocument()
  })

  it('dos clics dibujan la línea: celeste, con la flecha hacia "Afuera" y la etiqueta "Adentro" del otro lado', async () => {
    renderEditor()
    const user = userEvent.setup()
    const canvas = await findCanvas()

    await user.click(screen.getByRole('button', { name: TOOL_PASSAGE }))
    clickAt(canvas, 300, 600)
    expect(screen.getByTestId('passage-line-start')).toHaveClass('fill-cyan-400')
    expect(screen.getByRole('status')).toHaveTextContent(/segundo punto/)
    clickAt(canvas, 700, 600)

    expect(passageGroup()).not.toBeNull()
    expect(passageGroup()?.querySelector('line')).toHaveClass('stroke-cyan-400')
    expect(screen.getByTestId('passage-arrow-label')).toHaveTextContent('Afuera →')
    expect(screen.getByTestId('passage-inside-label')).toHaveTextContent('Adentro')
    expect(screen.getByRole('status')).toHaveTextContent(/Línea de paso definida: la flecha celeste apunta hacia afuera/)
    // No es la línea de dirección del LPR.
    expect(document.querySelector('[data-testid="direction-line"]')).toBeNull()
  })

  it('no obliga a dibujar una zona: con solo la línea guarda la línea y NO toca las zonas', async () => {
    const handlers = renderEditor()
    const user = userEvent.setup()
    const canvas = await findCanvas()

    await drawPassageLine(canvas, user)
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onSavePassageLine).toHaveBeenCalledTimes(1))
    expect(handlers.onSavePassageLine).toHaveBeenCalledWith({ from: { x: 0.3, y: 0.6 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' })
    expect(handlers.onSaveZones).not.toHaveBeenCalled()
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalled())
    expect(toast.success).toHaveBeenCalled()
  })

  it('"Invertir lado de afuera" cambia exitSide y mueve la flecha', async () => {
    const handlers = renderEditor()
    const user = userEvent.setup()
    const canvas = await findCanvas()

    await drawPassageLine(canvas, user)
    const arrow = () => document.querySelector('[data-testid="passage-arrow"]') as SVGLineElement
    const tipBefore = Number(arrow().getAttribute('y2'))
    await user.click(screen.getByRole('button', { name: 'Invertir lado de afuera' }))

    expect(passageGroup()).toHaveAttribute('data-exit-side', 'right')
    expect(Number(arrow().getAttribute('y2'))).not.toBe(tipBefore)
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onSavePassageLine).toHaveBeenCalledWith({ ...SAVED_LINE, exitSide: 'right' }))
  })

  it('arranca con la línea guardada, mantiene su lado de afuera y se puede arrastrar un extremo', async () => {
    const handlers = renderEditor({ initialPassageLine: SAVED_LINE })
    const user = userEvent.setup()
    const canvas = await findCanvas()

    expect(passageGroup()).toHaveAttribute('data-exit-side', 'left')
    const handle = canvas.querySelector('[data-testid="passage-line"] g.cursor-move') as SVGGElement
    fireEvent.mouseDown(handle, { clientX: 300, clientY: 600 })
    fireEvent.mouseMove(window, { clientX: 250, clientY: 650 })
    fireEvent.mouseUp(window)
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onSavePassageLine).toHaveBeenCalledTimes(1))
    expect(handlers.onSavePassageLine).toHaveBeenCalledWith({ from: { x: 0.25, y: 0.65 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' })
  })

  it('"Borrar línea de paso" la quita y se guarda como null (desactiva el registro)', async () => {
    const handlers = renderEditor({ initialPassageLine: SAVED_LINE })
    const user = userEvent.setup()
    await findCanvas()

    await user.click(screen.getByRole('button', { name: 'Borrar línea de paso' }))
    expect(passageGroup()).toBeNull()
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onSavePassageLine).toHaveBeenCalledWith(null))
    expect(handlers.onSaveZones).not.toHaveBeenCalled()
  })

  it('no deja guardar una línea demasiado corta', async () => {
    const handlers = renderEditor({ initialPassageLine: { from: { x: 0.5, y: 0.5 }, to: { x: 0.6, y: 0.5 }, exitSide: 'left' } })
    const user = userEvent.setup()
    const canvas = await findCanvas()

    const handle = canvas.querySelectorAll('[data-testid="passage-line"] g.cursor-move')[1] as SVGGElement
    fireEvent.mouseDown(handle, { clientX: 600, clientY: 500 })
    fireEvent.mouseMove(window, { clientX: 510, clientY: 500 })
    fireEvent.mouseUp(window)
    await user.click(screen.getByRole('button', { name: SAVE }))

    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/La línea de paso es demasiado corta/))
    expect(handlers.onSavePassageLine).not.toHaveBeenCalled()
  })

  it('solo zonas: guarda las zonas con su tipo y no llama a la línea', async () => {
    const handlers = renderEditor()
    const user = userEvent.setup()
    const canvas = await findCanvas()

    await drawZone(canvas)
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onSaveZones).toHaveBeenCalledWith([ZONE]))
    expect(handlers.onSavePassageLine).not.toHaveBeenCalled()
  })

  it('zonas y línea juntas: dos llamadas, y se cierra solo si ambas funcionan', async () => {
    const handlers = renderEditor()
    const user = userEvent.setup()
    const canvas = await findCanvas()

    await drawZone(canvas)
    await drawPassageLine(canvas, user)
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1))
    expect(handlers.onSaveZones).toHaveBeenCalledTimes(1)
    expect(handlers.onSavePassageLine).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('sin cambios no llama a nada y cierra', async () => {
    const handlers = renderEditor({
      initialZones: [ZONE.points],
      initialZoneSettings: [ZONE],
      initialPassageLine: SAVED_LINE,
    })
    const user = userEvent.setup()
    await findCanvas()

    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onClose).toHaveBeenCalled())
    expect(handlers.onSaveZones).not.toHaveBeenCalled()
    expect(handlers.onSavePassageLine).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith('No hay cambios para guardar')
  })

  describe('fallo parcial', () => {
    it('zonas guardadas y línea rechazada: no se cierra, dice qué quedó guardado y reintenta SOLO la línea', async () => {
      const handlers = renderEditor()
      handlers.onSavePassageLine.mockRejectedValueOnce(new Error('Sin permiso para cambiar la cámara'))
      const user = userEvent.setup()
      const canvas = await findCanvas()

      await drawZone(canvas)
      await drawPassageLine(canvas, user)
      await user.click(screen.getByRole('button', { name: SAVE }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Se guardó las zonas, pero NO se guardó la línea de paso.')
      expect(alert).toHaveTextContent('Sin permiso para cambiar la cámara')
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('NO se guardó la línea de paso'))
      expect(toast.success).not.toHaveBeenCalled()
      expect(handlers.onClose).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', { name: SAVE }))

      await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1))
      // Las zonas ya estaban guardadas: no se reenvían.
      expect(handlers.onSaveZones).toHaveBeenCalledTimes(1)
      expect(handlers.onSavePassageLine).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('línea guardada y zonas rechazadas: lo dice al revés y reintenta SOLO las zonas', async () => {
      const handlers = renderEditor()
      handlers.onSaveZones.mockRejectedValueOnce(new Error('Zonas inválidas'))
      const user = userEvent.setup()
      const canvas = await findCanvas()

      await drawZone(canvas)
      await drawPassageLine(canvas, user)
      await user.click(screen.getByRole('button', { name: SAVE }))

      expect(await screen.findByRole('alert')).toHaveTextContent('Se guardó la línea de paso, pero NO se guardó las zonas.')
      expect(handlers.onClose).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', { name: SAVE }))

      await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1))
      expect(handlers.onSavePassageLine).toHaveBeenCalledTimes(1)
      expect(handlers.onSaveZones).toHaveBeenCalledTimes(2)
    })

    it('ambas fallan: dice que no se guardó nada y reintenta ambas', async () => {
      const handlers = renderEditor()
      handlers.onSaveZones.mockRejectedValueOnce(new Error('Falla A'))
      handlers.onSavePassageLine.mockRejectedValueOnce(new Error('Falla B'))
      const user = userEvent.setup()
      const canvas = await findCanvas()

      await drawZone(canvas)
      await drawPassageLine(canvas, user)
      await user.click(screen.getByRole('button', { name: SAVE }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('No se guardó las zonas y la línea de paso.')
      expect(alert).toHaveTextContent('Falla A')
      expect(alert).toHaveTextContent('Falla B')
      expect(alert).not.toHaveTextContent('Se guardó')

      await user.click(screen.getByRole('button', { name: SAVE }))

      await waitFor(() => expect(handlers.onClose).toHaveBeenCalledTimes(1))
      expect(handlers.onSaveZones).toHaveBeenCalledTimes(2)
      expect(handlers.onSavePassageLine).toHaveBeenCalledTimes(2)
    })

    it('un fallo de la línea sola mantiene abierto el editor con el aviso a la vista', async () => {
      const handlers = renderEditor()
      handlers.onSavePassageLine.mockRejectedValue(new Error('Servidor caído'))
      const user = userEvent.setup()
      const canvas = await findCanvas()

      await drawPassageLine(canvas, user)
      await user.click(screen.getByRole('button', { name: SAVE }))

      expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó la línea de paso. Servidor caído')
      expect(handlers.onClose).not.toHaveBeenCalled()
      expect(handlers.onSaveZones).not.toHaveBeenCalled()
      // Sigue editable: el botón vuelve a estar activo para reintentar.
      expect(screen.getByRole('button', { name: SAVE })).toBeEnabled()
    })
  })

  it('"Reiniciar Todo" también quita la línea de paso', async () => {
    const handlers = renderEditor({ initialPassageLine: SAVED_LINE })
    const user = userEvent.setup()
    await findCanvas()

    await user.click(screen.getByRole('button', { name: 'Reiniciar Todo' }))
    await user.click(screen.getByRole('button', { name: SAVE }))

    await waitFor(() => expect(handlers.onSavePassageLine).toHaveBeenCalledWith(null))
  })

  it('con el Guardián apagado en la cámara avisa que la línea no registrará nada hasta activarlo', () => {
    renderEditor({ guardianDisabled: true })

    expect(screen.getByRole('note')).toHaveTextContent(/El Guardián está apagado en esta cámara/)
  })

  it('con el Guardián activo no muestra ese aviso', () => {
    renderEditor({ guardianDisabled: false })

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('abre directamente en la herramienta de línea con initialTool="line"', async () => {
    renderEditor({ initialTool: 'line' })
    await findCanvas()

    expect(screen.getByRole('button', { name: TOOL_PASSAGE })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Zona' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('la herramienta de línea y la de zona son botones con estado accesible', async () => {
    renderEditor()
    const user = userEvent.setup()
    const group = screen.getByRole('group', { name: 'Herramienta del lienzo' })

    expect(within(group).getByRole('button', { name: 'Zona' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(group).getByRole('button', { name: TOOL_PASSAGE }))
    expect(within(group).getByRole('button', { name: TOOL_PASSAGE })).toHaveAttribute('aria-pressed', 'true')
  })
})
