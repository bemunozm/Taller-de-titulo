import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'react-toastify'
import { ApiError } from '@/helpers/httpErrors'
import { playerMock } from '@/test/playerMock'
import { tapAt, installEditorGeometry } from '@/test/editorGeometry'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { CameraLprSettingsResponse, DirectionLine, LprSettings } from '@/types/index'
import { PlatesSheet } from './PlatesSheet'

const CAMERA = { id: '11111111-1111-4111-8111-111111111111', name: 'Portón HD', location: 'Acceso vehicular', mountPath: 'porton-hd' }

const ZONE = [
  [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
  ],
]
const LINE: DirectionLine = { from: { x: 0.2, y: 0.7 }, to: { x: 0.85, y: 0.75 }, exitSide: 'left' }

const cameraApi = vi.hoisted(() => ({
  getCameraLprSettings: vi.fn(),
  updateCameraLprSettings: vi.fn(),
  resetCameraLprSettings: vi.fn(),
}))
vi.mock('@/api/CameraAPI', () => cameraApi)
vi.mock('@/components/CameraPlayer', async () => await import('@/test/cameraPlayerMock'))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

installEditorGeometry()

function response(lprSettings: LprSettings | null): CameraLprSettingsResponse {
  return { id: CAMERA.id, name: CAMERA.name, enableLpr: true, lprSettings }
}

const FULL_SETTINGS: LprSettings = {
  action: 'register',
  direction: 'both',
  zone: ZONE,
  detectorImgsz: 1920,
  sampleFps: 8,
  crop: { minWidth: 60, maxWidth: 250, minRatio: 0.8, maxRatio: 6 },
  confirmReads: 3,
}

interface RenderOptions {
  canEdit?: boolean
  camera?: typeof CAMERA & { active?: boolean }
}

async function renderSheet(settings: LprSettings | null, { canEdit = true, camera = CAMERA }: RenderOptions = {}) {
  cameraApi.getCameraLprSettings.mockResolvedValue(response(settings))
  const onClose = vi.fn()
  const view = renderWithProviders(<PlatesSheet camera={camera} canEdit={canEdit} open onClose={onClose} />)
  await screen.findByRole('group', { name: '¿Qué hace al leer una patente?' })
  return { ...view, onClose, user: userEvent.setup() }
}

type User = ReturnType<typeof userEvent.setup>

async function openAdvanced(user: User) {
  await user.click(screen.getByRole('button', { name: 'Ajustes avanzados' }))
}

function lastSavedPayload(): LprSettings {
  const call = cameraApi.updateCameraLprSettings.mock.calls.at(-1)
  expect(call?.[0]).toBe(CAMERA.id)
  return call?.[1] as LprSettings
}

function pressed(name: string): boolean {
  return screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true'
}

const SAVE = { name: 'Guardar' }

beforeEach(() => {
  playerMock.status = 'live'
  cameraApi.updateCameraLprSettings.mockResolvedValue(response(null))
  cameraApi.resetCameraLprSettings.mockResolvedValue(response(null))
})

describe('PlatesSheet: carga', () => {
  it('pide la configuración y la muestra en las secciones y en los ajustes avanzados', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)

    expect(cameraApi.getCameraLprSettings).toHaveBeenCalledWith(CAMERA.id)
    expect(screen.getByRole('dialog', { name: 'Patentes' })).toHaveAccessibleDescription('Portón HD · Acceso vehicular')
    expect(pressed('Solo registrar')).toBe(true)
    expect(pressed('Ambos')).toBe(true)
    expect(pressed('Recomendada')).toBe(true)
    expect(screen.getByText(/1 zona · solo lee patentes dentro de ella/)).toBeInTheDocument()

    await openAdvanced(user)
    expect(screen.getByLabelText('Tamaño de análisis')).toHaveValue('1920')
    expect(screen.getByLabelText('Veces por segundo')).toHaveValue('8')
    expect(screen.getByLabelText('Ancho mínimo')).toHaveValue('60')
    expect(screen.getByLabelText('Ancho máximo')).toHaveValue('250')
    expect(screen.getByLabelText('Forma mínima')).toHaveValue('0.8')
    expect(screen.getByLabelText('Forma máxima')).toHaveValue('6')
    expect(screen.getByLabelText('Lecturas iguales para confiar')).toHaveValue('3')
  })

  it('sin configuración (null): "Solo registrar", sentido sin elegir, calidad básica y campos con su valor por defecto', async () => {
    const { user } = await renderSheet(null)

    expect(pressed('Solo registrar')).toBe(true)
    for (const name of ['Entran', 'Salen', 'Ambos']) expect(pressed(name)).toBe(false)
    expect(pressed('Básica')).toBe(true)
    expect(screen.getByText('Sin zona: lee en toda la imagen.')).toBeInTheDocument()

    await openAdvanced(user)
    expect(screen.getByLabelText('Veces por segundo')).toHaveValue('')
    expect(screen.getByLabelText('Veces por segundo')).toHaveAttribute('placeholder', '1')
    expect(screen.getByLabelText('Lecturas iguales para confiar')).toHaveAttribute('placeholder', '3')
    expect(screen.getByLabelText('Tamaño de análisis')).toHaveValue('')
  })

  it('explica que "Solo registrar" nunca abre el portón', async () => {
    await renderSheet(null)

    expect(screen.getByText(/Nunca abre el portón ni avisa a portería/)).toBeInTheDocument()
  })

  it('un objeto sin modo también se muestra como "Solo registrar"', async () => {
    await renderSheet({ sampleFps: 4 })

    expect(pressed('Solo registrar')).toBe(true)
  })

  it('al elegir "Abrir el portón" advierte que abrirá el portón de verdad', async () => {
    const { user } = await renderSheet(null)
    expect(screen.queryByText(/abrirá el portón de verdad/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Abrir el portón' }))
    expect(screen.getByText(/abrirá el portón de verdad/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Solo registrar' }))
    expect(screen.queryByText(/abrirá el portón de verdad/)).not.toBeInTheDocument()
  })

  it('mientras carga muestra siluetas y no un texto suelto', async () => {
    cameraApi.getCameraLprSettings.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<PlatesSheet camera={CAMERA} canEdit open onClose={vi.fn()} />)

    expect(await screen.findByText('Cargando la configuración')).toBeInTheDocument()
    expect(screen.getByRole('status', { busy: true })).toBeInTheDocument()
    expect(screen.queryByText('Cargando configuración...')).not.toBeInTheDocument()
  })

  it('si la carga falla muestra un mensaje claro (sin el error técnico) y permite reintentar', async () => {
    cameraApi.getCameraLprSettings.mockRejectedValueOnce(new ApiError('Cámara inexistente', 404))
    const user = userEvent.setup()
    renderWithProviders(<PlatesSheet camera={CAMERA} canEdit open onClose={vi.fn()} />)

    expect(await screen.findByText('No pudimos cargar la configuración')).toBeInTheDocument()
    expect(screen.getByText('Revisa tu conexión e inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText('Cámara inexistente')).not.toBeInTheDocument()

    cameraApi.getCameraLprSettings.mockResolvedValue(response(null))
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('group', { name: '¿Qué hace al leer una patente?' })).toBeInTheDocument()
  })

  it('con la carga fallida solo se puede cerrar', async () => {
    cameraApi.getCameraLprSettings.mockRejectedValueOnce(new ApiError('x', 500))
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderWithProviders(<PlatesSheet camera={CAMERA} canEdit={false} open onClose={onClose} />)
    await screen.findByText('No pudimos cargar la configuración')

    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    const closeButtons = screen.getAllByRole('button', { name: 'Cerrar' })
    await user.click(closeButtons[closeButtons.length - 1] as HTMLElement)

    expect(onClose).toHaveBeenCalled()
  })
})

describe('PlatesSheet: guardado', () => {
  it('envía el objeto completo con los valores editados y confirma el guardado', async () => {
    const { user, onClose } = await renderSheet(null)

    await user.click(screen.getByRole('button', { name: 'Ambos' }))
    await openAdvanced(user)
    await user.selectOptions(screen.getByLabelText('Tamaño de análisis'), '1920')
    await user.type(screen.getByLabelText('Veces por segundo'), '8')
    await user.type(screen.getByLabelText('Ancho mínimo'), '60')
    await user.type(screen.getByLabelText('Ancho máximo'), '250')
    await user.type(screen.getByLabelText('Forma mínima'), '0.8')
    await user.type(screen.getByLabelText('Forma máxima'), '6')
    await user.type(screen.getByLabelText('Lecturas iguales para confiar'), '3')
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({
      action: 'register',
      direction: 'both',
      detectorImgsz: 1920,
      sampleFps: 8,
      crop: { minWidth: 60, maxWidth: 250, minRatio: 0.8, maxRatio: 6 },
      confirmReads: 3,
    })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(toast.success).toHaveBeenCalledWith('Guardado. La cámara usará la configuración nueva en menos de un minuto.')
  })

  it('conserva en el envío lo ya guardado (incluida la zona) porque el PATCH reemplaza todo', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)

    await openAdvanced(user)
    const fps = screen.getByLabelText('Veces por segundo')
    await user.clear(fps)
    await user.type(fps, '10')
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ ...FULL_SETTINGS, sampleFps: 10 })
  })

  it('los campos vacíos no se envían: solo viaja el modo', async () => {
    const { user } = await renderSheet(null)

    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register' })
  })

  it('"Sin tope de ancho máximo" envía crop.maxWidth null y apaga el campo', async () => {
    const { user } = await renderSheet({ crop: { minWidth: 40, maxWidth: 300 } })

    await openAdvanced(user)
    await user.click(screen.getByRole('switch', { name: 'Sin tope de ancho máximo' }))
    expect(screen.getByLabelText('Ancho máximo')).toBeDisabled()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register', crop: { minWidth: 40, maxWidth: null } })
  })

  it('carga maxWidth null como "sin tope"', async () => {
    const { user } = await renderSheet({ crop: { maxWidth: null } })

    await openAdvanced(user)
    expect(screen.getByRole('switch', { name: 'Sin tope de ancho máximo' })).toBeChecked()
    expect(screen.getByLabelText('Ancho máximo')).toBeDisabled()
  })

  it('un error del backend se muestra en el pie y la hoja sigue abierta', async () => {
    cameraApi.updateCameraLprSettings.mockRejectedValueOnce(new ApiError('Configuración inválida', 400))
    const { user, onClose } = await renderSheet(null)

    await user.click(screen.getByRole('button', SAVE))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No se pudo guardar')
    expect(alert).toHaveTextContent('Configuración inválida')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', SAVE)).toBeEnabled()
  })

  it('el aviso de error se retira en cuanto cambia algo', async () => {
    cameraApi.updateCameraLprSettings.mockRejectedValueOnce(new ApiError('Falla', 500))
    const { user } = await renderSheet(null)
    await user.click(screen.getByRole('button', SAVE))
    await screen.findByRole('alert')

    await user.click(screen.getByRole('button', { name: 'Ambos' }))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('PlatesSheet: errores al escribir', () => {
  it('veces por segundo fuera de rango (1 a 15) se avisa apenas se escribe y bloquea el guardado', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Veces por segundo'), '20')

    expect(screen.getByText('Veces por segundo: debe estar entre 1 y 15')).toBeInTheDocument()
    expect(screen.getByLabelText('Veces por segundo')).toBeInvalid()
    await user.click(screen.getByRole('button', SAVE))
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Revisa los campos marcados')
  })

  it('el error desaparece al corregir', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)
    const fps = screen.getByLabelText('Veces por segundo')

    await user.type(fps, '20')
    await user.clear(fps)
    await user.type(fps, '8')

    expect(screen.queryByText(/debe estar entre 1 y 15/)).not.toBeInTheDocument()
  })

  it('ancho máximo menor que el mínimo', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Ancho mínimo'), '300')
    await user.type(screen.getByLabelText('Ancho máximo'), '100')

    expect(screen.getByText('El ancho máximo no puede ser menor que el mínimo.')).toBeInTheDocument()
  })

  it('forma máxima menor que la mínima', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Forma mínima'), '6')
    await user.type(screen.getByLabelText('Forma máxima'), '2')

    expect(screen.getByText('La forma máxima no puede ser menor que la mínima.')).toBeInTheDocument()
  })

  it('ancho mínimo y lecturas deben ser enteros dentro de rango', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Ancho mínimo'), '2500')
    await user.type(screen.getByLabelText('Lecturas iguales para confiar'), '2.5')

    expect(screen.getByText('Ancho mínimo: debe estar entre 0 y 2000')).toBeInTheDocument()
    expect(screen.getByText('Lecturas iguales para confiar: debe ser un número entero')).toBeInTheDocument()
  })

  it('con "Abrir el portón" exige al menos 3 lecturas y bloquea el guardado', async () => {
    const { user } = await renderSheet(null)
    await user.click(screen.getByRole('button', { name: 'Abrir el portón' }))
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Lecturas iguales para confiar'), '2')

    expect(screen.getByText('Con "Abrir el portón" se necesitan al menos 3 lecturas.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
  })

  it('en "Solo registrar" menos de 3 lecturas es solo un aviso y se puede guardar', async () => {
    const { user } = await renderSheet({ action: 'register' })
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Lecturas iguales para confiar'), '2')

    expect(screen.getByText('Con menos de 3 lecturas se pueden registrar patentes mal leídas.')).toBeInTheDocument()
    expect(screen.getByLabelText('Lecturas iguales para confiar')).toBeValid()
    await user.click(screen.getByRole('button', SAVE))
    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toMatchObject({ confirmReads: 2 })
  })

  it('un par de recorte incompleto se avisa al escribir', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Ancho mínimo'), '60')
    await user.type(screen.getByLabelText('Forma máxima'), '6')

    expect(screen.getByText('Indica también el ancho máximo, o marca "Sin tope".')).toBeInTheDocument()
    expect(screen.getByText('Indica también la forma mínima.')).toBeInTheDocument()
  })

  it('"Sin tope" completa el par de ancho', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Ancho mínimo'), '60')
    await user.click(screen.getByRole('switch', { name: 'Sin tope de ancho máximo' }))
    expect(screen.queryByText(/Indica también el ancho máximo/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register', crop: { minWidth: 60, maxWidth: null } })
  })

  it('con errores en los ajustes plegados, guardar los abre y los muestra', async () => {
    const { user } = await renderSheet({ action: 'access', confirmReads: 2 })
    expect(screen.queryByLabelText('Lecturas iguales para confiar')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', SAVE))

    expect(await screen.findByText('Con "Abrir el portón" se necesitan al menos 3 lecturas.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ajustes avanzados' })).toHaveAttribute('aria-expanded', 'true')
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
  })

  it('una zona inválida (fuera de 0..1) lo dice junto a la zona y no guarda', async () => {
    const { user } = await renderSheet({ action: 'register', zone: [[{ x: -0.2, y: 0.1 }, { x: 0.5, y: 0.1 }, { x: 0.5, y: 0.5 }]] })

    expect(screen.getByText(/La zona de lectura no es válida/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
  })
})

describe('PlatesSheet: enderezar la patente', () => {
  it('el número escrito viaja como número en el payload', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Enderezar la patente'), '-12.5')
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register', plateRotationDeg: -12.5 })
  })

  it('vacío se omite del payload', async () => {
    const { user } = await renderSheet(null)

    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).not.toHaveProperty('plateRotationDeg')
  })

  it('fuera de -45 a 45 se avisa al escribir', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Enderezar la patente'), '46')

    expect(screen.getByText('Enderezar la patente: debe estar entre -45 y 45')).toBeInTheDocument()
  })

  it('carga el valor guardado y la calidad recomendada no lo toca', async () => {
    const { user } = await renderSheet({ action: 'access', plateRotationDeg: 20 })
    await openAdvanced(user)
    const field = screen.getByLabelText('Enderezar la patente')
    expect(field).toHaveValue('20')

    await user.click(screen.getByRole('button', { name: 'Recomendada' }))

    expect(field).toHaveValue('20')
  })

  it('sin permiso el campo es de solo lectura', async () => {
    const { user } = await renderSheet({ action: 'access', plateRotationDeg: 20 }, { canEdit: false })
    await openAdvanced(user)

    expect(screen.getByLabelText('Enderezar la patente')).toBeDisabled()
  })
})

describe('PlatesSheet: calidad de lectura', () => {
  it('"Recomendada" completa los siete ajustes sin guardar y conserva modo, sentido y zona', async () => {
    const { user } = await renderSheet({ action: 'register', direction: 'exit', zone: ZONE })
    expect(pressed('Básica')).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Recomendada' }))

    expect(pressed('Recomendada')).toBe(true)
    await openAdvanced(user)
    expect(screen.getByLabelText('Tamaño de análisis')).toHaveValue('1920')
    expect(screen.getByLabelText('Veces por segundo')).toHaveValue('8')
    expect(screen.getByLabelText('Ancho mínimo')).toHaveValue('60')
    expect(screen.getByLabelText('Ancho máximo')).toHaveValue('250')
    expect(screen.getByLabelText('Forma mínima')).toHaveValue('0.8')
    expect(screen.getByLabelText('Forma máxima')).toHaveValue('6')
    expect(screen.getByLabelText('Lecturas iguales para confiar')).toHaveValue('3')
    expect(pressed('Solo registrar')).toBe(true)
    expect(pressed('Salen')).toBe(true)
    expect(screen.getByText(/1 zona · solo lee/)).toBeInTheDocument()
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
  })

  it('al guardar después, el PATCH lleva los valores recomendados y conserva el resto', async () => {
    const { user } = await renderSheet({ action: 'register', direction: 'exit', zone: ZONE })

    await user.click(screen.getByRole('button', { name: 'Recomendada' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({
      action: 'register',
      direction: 'exit',
      zone: ZONE,
      detectorImgsz: 1920,
      sampleFps: 8,
      confirmReads: 3,
      crop: { minWidth: 60, maxWidth: 250, minRatio: 0.8, maxRatio: 6 },
    })
  })

  it('"Básica" deja los campos vacíos y quita el "sin tope"', async () => {
    const { user } = await renderSheet({ ...FULL_SETTINGS, crop: { minWidth: 60, maxWidth: null } })

    await user.click(screen.getByRole('button', { name: 'Básica' }))
    await openAdvanced(user)

    expect(screen.getByLabelText('Tamaño de análisis')).toHaveValue('')
    expect(screen.getByLabelText('Veces por segundo')).toHaveValue('')
    expect(screen.getByLabelText('Ancho mínimo')).toHaveValue('')
    expect(screen.getByRole('switch', { name: 'Sin tope de ancho máximo' })).not.toBeChecked()
    expect(pressed('Básica')).toBe(true)
  })

  it('reconoce "Recomendada", "Básica" y "A medida" según los valores guardados', async () => {
    const recommended = await renderSheet(FULL_SETTINGS)
    expect(pressed('Recomendada')).toBe(true)
    recommended.unmount()

    const basic = await renderSheet({ action: 'access' })
    expect(pressed('Básica')).toBe(true)
    basic.unmount()

    await renderSheet({ sampleFps: 4 })
    expect(pressed('A medida')).toBe(true)
    expect(pressed('Recomendada')).toBe(false)
    expect(pressed('Básica')).toBe(false)
  })

  it('al tocar un ajuste avanzado pasa sola a "A medida"; al volver a los valores recomendados, vuelve', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)
    await openAdvanced(user)
    const fps = screen.getByLabelText('Veces por segundo')

    await user.clear(fps)
    await user.type(fps, '5')
    expect(pressed('A medida')).toBe(true)

    await user.clear(fps)
    await user.type(fps, '8')
    expect(pressed('Recomendada')).toBe(true)
  })

  it('el enderezado no cambia la calidad elegida', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)
    await openAdvanced(user)

    await user.type(screen.getByLabelText('Enderezar la patente'), '5')

    expect(pressed('Recomendada')).toBe(true)
  })

  it('"A medida" abre los ajustes avanzados sin tocar los valores', async () => {
    const { user } = await renderSheet(null)
    expect(screen.queryByLabelText('Veces por segundo')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'A medida' }))

    expect(screen.getByLabelText('Veces por segundo')).toHaveValue('')
    expect(pressed('Básica')).toBe(true)
  })

  it('cada calidad se explica en una frase y no dice que requiere tarjeta gráfica', async () => {
    const { user } = await renderSheet(null)

    expect(screen.getByText(/Los valores por defecto\. Gasta menos/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Recomendada' }))
    expect(screen.getByText(/Pensada para un portón: lee autos en movimiento a pocos metros y confirma cada patente con 3 lecturas iguales/)).toBeInTheDocument()
    expect(screen.queryByText(/GPU|tarjeta gráfica/i)).not.toBeInTheDocument()
  })

  it('los tamaños de análisis tienen nombre', async () => {
    const { user } = await renderSheet(null)
    await openAdvanced(user)

    const options = within(screen.getByLabelText('Tamaño de análisis')).getAllByRole('option').map((option) => option.textContent)

    expect(options).toEqual(['Por defecto (Pequeño, 640)', 'Pequeño (640)', 'Mediano (960)', 'Grande (1280)', 'Muy grande (1920)'])
  })

  it('en solo lectura no se puede cambiar la calidad', async () => {
    await renderSheet(null, { canEdit: false })

    expect(screen.getByRole('button', { name: 'Recomendada' })).toBeDisabled()
  })
})

describe('PlatesSheet: sentido de los vehículos', () => {
  it('sin elegir lo explica y la línea decide', async () => {
    await renderSheet(null)

    expect(screen.getByText(/Sin elegir\. Si dibujas una línea de sentido, la línea decide/)).toBeInTheDocument()
  })

  it('con "Abrir el portón" y "Salen" explica que solo abre al salir, que lo contrario solo se registra y la nota del minuto', async () => {
    await renderSheet({ action: 'access', direction: 'exit' })

    expect(screen.getByText(/solo abre a los vehículos que van saliendo/)).toBeInTheDocument()
    expect(screen.getByText(/la lectura solo se registra: no abre ni consulta al conserje/)).toBeInTheDocument()
    expect(screen.getByText(/entra y vuelve a salir en cerca de un minuto solo queda registrado en su salida/)).toBeInTheDocument()
  })

  it('con "Abrir el portón" y "Entran" explica el caso simétrico', async () => {
    await renderSheet({ action: 'access', direction: 'entry' })

    expect(screen.getByText(/solo abre a los vehículos que van entrando/)).toBeInTheDocument()
    expect(screen.getByText(/sale y vuelve a entrar en cerca de un minuto solo queda registrado en su entrada/)).toBeInTheDocument()
  })

  it.each([
    ['"Ambos" con "Abrir el portón"', { action: 'access', direction: 'both' }],
    ['"Solo registrar" con "Salen"', { action: 'register', direction: 'exit' }],
    ['sin elegir con "Abrir el portón"', { action: 'access' }],
  ] as const)('%s: sin aviso de apertura por sentido', async (_label, settings) => {
    await renderSheet(settings)

    expect(screen.queryByText(/solo abre a los vehículos que van/)).not.toBeInTheDocument()
    expect(screen.queryByText(/cerca de un minuto/)).not.toBeInTheDocument()
  })

  it('cambiar el modo cambia el aviso del sentido fijo', async () => {
    const { user } = await renderSheet({ action: 'register', direction: 'exit' })
    expect(screen.queryByText(/solo abre a los vehículos que van/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Abrir el portón' }))

    expect(screen.getByText(/solo abre a los vehículos que van saliendo/)).toBeInTheDocument()
  })

  it('"Ambos" explica que deduce el sentido por el movimiento', async () => {
    await renderSheet({ direction: 'both' })

    expect(screen.getByText(/deduce el sentido por el movimiento del vehículo/)).toBeInTheDocument()
  })
})

describe('PlatesSheet: zona de lectura y línea de sentido en la misma hoja', () => {
  it('elegir una tarjeta activa esa herramienta en el editor de la misma hoja', async () => {
    const { user } = await renderSheet({ directionLine: LINE })
    const tools = screen.getByRole('group', { name: 'Herramienta del dibujo' })
    expect(within(tools).getByRole('button', { name: 'Zona de lectura' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Editar línea de sentido' }))

    expect(within(tools).getByRole('button', { name: 'Línea de sentido' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Invertir sentido' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Editar zona de lectura' }))
    expect(within(tools).getByRole('button', { name: 'Zona de lectura' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('dibujar la zona sobre la imagen la lleva al PATCH junto con el resto', async () => {
    const { user } = await renderSheet({ action: 'register', sampleFps: 8 })
    const surface = await screen.findByTestId('editor-surface')

    tapAt(surface, 0.1, 0.1)
    tapAt(surface, 0.9, 0.1)
    tapAt(surface, 0.9, 0.9)
    await user.click(screen.getByRole('button', { name: 'Cerrar zona' }))

    expect(screen.getByText(/1 zona · solo lee patentes dentro de ella/)).toBeInTheDocument()
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register', sampleFps: 8, zone: ZONE })
  })

  it('dibujar la línea: dos toques y viaja con su lado de salida según el sentido', async () => {
    const { user } = await renderSheet({ direction: 'exit' })
    await user.click(screen.getByRole('button', { name: 'Editar línea de sentido' }))
    const surface = await screen.findByTestId('editor-surface')

    tapAt(surface, 0.1, 0.5)
    tapAt(surface, 0.9, 0.5)
    expect(screen.getByText('Quien la cruza hacia la flecha, sale')).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({
      action: 'register',
      direction: 'exit',
      directionLine: { from: { x: 0.1, y: 0.5 }, to: { x: 0.9, y: 0.5 }, exitSide: 'left' },
    })
  })

  it('con "Entran" la flecha es de entrada: el lado de salida es el opuesto', async () => {
    const { user } = await renderSheet({ direction: 'entry' })
    await user.click(screen.getByRole('button', { name: 'Editar línea de sentido' }))
    const surface = await screen.findByTestId('editor-surface')

    tapAt(surface, 0.1, 0.5)
    tapAt(surface, 0.9, 0.5)
    expect(screen.getByText('Quien la cruza hacia la flecha, entra')).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toMatchObject({ directionLine: { exitSide: 'right' } })
  })

  it('sin línea explica que se usa el sentido de arriba', async () => {
    await renderSheet(null)

    expect(screen.getByText(/Sin línea: se usa el sentido de arriba y, si no hay, se deduce por el tamaño de la patente/)).toBeInTheDocument()
  })

  it('con línea, dice una sola vez que el cruce manda y que lo contrario se registra igual', async () => {
    await renderSheet({ directionLine: LINE })

    expect(screen.getAllByText(/La línea manda sobre el sentido elegido arriba/)).toHaveLength(1)
    expect(screen.getByText(/Si no alcanza a decidirlo, se usa ese sentido/)).toBeInTheDocument()
    expect(screen.getByText(/se registran igual, con su sentido real/)).toBeInTheDocument()
  })

  describe('registrar solo al cruzar la línea', () => {
    const SWITCH = { name: 'Registrar solo al cruzar la línea' }

    it('sin línea el interruptor está apagado, deshabilitado y explica por qué', async () => {
      await renderSheet(null)

      const toggle = screen.getByRole('switch', SWITCH)
      expect(toggle).toBeDisabled()
      expect(toggle).toHaveAttribute('aria-checked', 'false')
      expect(screen.getByText(/Dibuja primero la línea de sentido/)).toBeInTheDocument()
    })

    it('con línea se puede activar y viaja emitOn "lineCrossing" con la línea', async () => {
      const { user } = await renderSheet({ action: 'register', directionLine: LINE })

      expect(screen.getByRole('switch', SWITCH)).toBeEnabled()
      await user.click(screen.getByRole('switch', SWITCH))
      expect(screen.getByRole('switch', SWITCH)).toHaveAttribute('aria-checked', 'true')
      await user.click(screen.getByRole('button', SAVE))

      await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
      expect(lastSavedPayload()).toEqual({ action: 'register', emitOn: 'lineCrossing', directionLine: LINE })
    })

    it('carga activo, y al desactivarlo se guarda sin emitOn (vuelve a "read")', async () => {
      const { user } = await renderSheet({ action: 'register', emitOn: 'lineCrossing', directionLine: LINE })

      expect(screen.getByRole('switch', SWITCH)).toHaveAttribute('aria-checked', 'true')
      await user.click(screen.getByRole('switch', SWITCH))
      await user.click(screen.getByRole('button', SAVE))

      await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
      expect(lastSavedPayload()).toEqual({ action: 'register', directionLine: LINE })
    })

    it('al borrar la línea con la opción activa avisa y no guarda; se puede desactivar', async () => {
      const { user } = await renderSheet({ action: 'register', emitOn: 'lineCrossing', directionLine: LINE })

      await user.click(screen.getByRole('button', { name: 'Editar línea de sentido' }))
      await user.click(screen.getByRole('button', { name: /Borrar línea/ }))

      expect(screen.getByRole('alert')).toHaveTextContent(/Dibuja la línea de sentido o desactiva/)
      const toggle = screen.getByRole('switch', SWITCH)
      expect(toggle).toBeEnabled()
      await user.click(screen.getByRole('button', SAVE))
      expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()

      await user.click(toggle)
      expect(screen.queryByText(/Dibuja la línea de sentido o desactiva/)).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', SAVE))
      await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
      expect(lastSavedPayload()).toEqual({ action: 'register' })
    })

    it('con "Abrir el portón" lo dice en la descripción y activo oculta la nota de "se registran igual"', async () => {
      const { user } = await renderSheet({ action: 'access', confirmReads: 3, directionLine: LINE })

      await user.click(screen.getByRole('switch', SWITCH))
      expect(screen.getByText(/la patente se registra y abre el portón solo cuando el vehículo cruza la línea/)).toBeInTheDocument()
      expect(screen.queryByText(/La línea manda sobre el sentido elegido arriba/)).not.toBeInTheDocument()
    })

    it('sin permiso el interruptor no se puede cambiar', async () => {
      await renderSheet({ directionLine: LINE }, { canEdit: false })

      expect(screen.getByRole('switch', SWITCH)).toBeDisabled()
    })
  })

  it('cambiar el sentido no mueve la flecha: recalcula exitSide y se guarda así', async () => {
    const { user } = await renderSheet({ direction: 'exit', directionLine: { ...LINE, exitSide: 'left' } })

    await user.click(screen.getByRole('button', { name: 'Entran' }))
    expect(screen.getByText('Quien la cruza hacia la flecha, entra')).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toMatchObject({ direction: 'entry', directionLine: { ...LINE, exitSide: 'right' } })
  })

  it('volver al sentido anterior devuelve exitSide (la flecha nunca se movió): queda igual a lo guardado', async () => {
    const { user, onClose } = await renderSheet({ direction: 'exit', directionLine: LINE })

    await user.click(screen.getByRole('button', { name: 'Entran' }))
    await user.click(screen.getByRole('button', { name: 'Salen' }))
    await user.click(screen.getByRole('button', SAVE))

    // exitSide volvió al original: no hay nada distinto de lo guardado.
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith('No hay cambios para guardar')
    expect(onClose).toHaveBeenCalled()
  })

  it('con "Ambos" o sin elegir pregunta quién cruza hacia la flecha; con "Entran" o "Salen" no', async () => {
    const { user } = await renderSheet({ direction: 'both', directionLine: LINE })
    expect(screen.getByRole('radio', { name: 'Sale' })).toBeChecked()

    await user.click(screen.getByRole('radio', { name: 'Entra' }))
    expect(screen.getByText('Quien la cruza hacia la flecha, entra')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Salen' }))
    expect(screen.queryByRole('radio', { name: 'Entra' })).not.toBeInTheDocument()
  })

  it('elegir "Entra" con "Ambos" recalcula exitSide sin mover la flecha', async () => {
    const { user } = await renderSheet({ direction: 'both', directionLine: { ...LINE, exitSide: 'left' } })

    await user.click(screen.getByRole('radio', { name: 'Entra' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toMatchObject({ directionLine: { exitSide: 'right' } })
  })

  it('reenvía la línea ya guardada cuando cambia otra cosa (el PATCH reemplaza todo)', async () => {
    const { user } = await renderSheet({ action: 'register', directionLine: LINE })

    await user.click(screen.getByRole('button', { name: 'Entran' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toMatchObject({ action: 'register', direction: 'entry' })
    expect(lastSavedPayload().directionLine?.from).toEqual(LINE.from)
  })

  it('"Guardar" sin cambios en una cámara ya configurada dice que no hay cambios, cierra y no envía nada', async () => {
    const { user, onClose } = await renderSheet({ action: 'access', direction: 'entry', confirmReads: 3 })

    await user.click(screen.getByRole('button', SAVE))

    expect(toast.info).toHaveBeenCalledWith('No hay cambios para guardar')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
  })

  it('borrar la línea en el editor la quita del PATCH', async () => {
    const { user } = await renderSheet({ directionLine: LINE })
    await user.click(screen.getByRole('button', { name: 'Editar línea de sentido' }))

    await user.click(screen.getByRole('button', { name: 'Borrar línea' }))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register' })
  })

  it('un dibujo sin terminar no se guarda y dice por qué', async () => {
    const { user } = await renderSheet(null)
    const surface = await screen.findByTestId('editor-surface')

    tapAt(surface, 0.1, 0.1)
    tapAt(surface, 0.9, 0.1)
    await user.click(screen.getByRole('button', SAVE))

    expect(screen.getByRole('alert')).toHaveTextContent('Tienes un dibujo sin terminar')
    expect(screen.getByRole('alert')).toHaveTextContent('Cierra la zona con "Cerrar zona" o bórrala antes de guardar.')
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
  })

  it('sin señal de video muestra la cuadrícula con la zona guardada', async () => {
    playerMock.status = 'failed'
    await renderSheet({ zone: ZONE, directionLine: LINE })

    expect(screen.getByTestId('offline-grid')).toBeInTheDocument()
    expect(screen.getByText('Se muestran las zonas guardadas')).toBeInTheDocument()
    expect(screen.getByTestId('zone-shape')).toBeInTheDocument()
  })

  it('una cámara desactivada lo dice en la imagen', async () => {
    await renderSheet(null, { camera: { ...CAMERA, active: false } })

    expect(screen.getByText('Desactivada')).toBeInTheDocument()
  })
})

describe('PlatesSheet: restablecer', () => {
  it('pide confirmación con el texto corregido y luego restablece (PATCH {})', async () => {
    const { user, onClose } = await renderSheet(FULL_SETTINGS)

    await user.click(screen.getByRole('button', { name: 'Restablecer' }))
    const dialog = screen.getByRole('alertdialog', { name: '¿Restablecer las patentes?' })
    expect(dialog).toHaveTextContent('Se borran la zona, la línea de sentido y los ajustes.')
    expect(dialog).toHaveTextContent('La cámara queda en "Solo registrar" y deja de abrir el portón.')
    expect(dialog).not.toHaveTextContent('control de acceso')
    expect(cameraApi.resetCameraLprSettings).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Restablecer' }))

    await waitFor(() => expect(cameraApi.resetCameraLprSettings).toHaveBeenCalledWith(CAMERA.id))
    expect(cameraApi.updateCameraLprSettings).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('cancelar la confirmación no restablece nada', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)

    await user.click(screen.getByRole('button', { name: 'Restablecer' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }))

    expect(cameraApi.resetCameraLprSettings).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('si el servidor rechaza, avisa en el pie y la hoja sigue abierta', async () => {
    cameraApi.resetCameraLprSettings.mockRejectedValueOnce(new ApiError('Sin permiso', 403))
    const { user, onClose } = await renderSheet(FULL_SETTINGS)

    await user.click(screen.getByRole('button', { name: 'Restablecer' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restablecer' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Sin permiso')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('PlatesSheet: cambios sin guardar', () => {
  it('sin cambios no hay indicador y cerrar no pregunta', async () => {
    const { user, onClose } = await renderSheet(FULL_SETTINGS)
    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con cambios muestra "Cambios sin guardar" y Cancelar pregunta antes de salir', async () => {
    const { user, onClose } = await renderSheet(FULL_SETTINGS)

    await user.click(screen.getByRole('button', { name: 'Salen' }))
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    const dialog = screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Seguir editando' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('el botón de cerrar de la cabecera y Escape también preguntan; Escape con la pregunta abierta la cierra', async () => {
    const { user, onClose } = await renderSheet(FULL_SETTINGS)
    await user.click(screen.getByRole('button', { name: 'Salen' }))

    await user.click(screen.getAllByRole('button', { name: 'Cerrar' })[0] as HTMLElement)
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('sin cambios Escape cierra directo', async () => {
    const { user, onClose } = await renderSheet(FULL_SETTINGS)

    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('volver al valor original quita el indicador', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)

    await user.click(screen.getByRole('button', { name: 'Salen' }))
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ambos' }))

    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()
  })

  it('un dibujo a medias cuenta como cambio sin guardar', async () => {
    const { user, onClose } = await renderSheet(null)
    const surface = await screen.findByTestId('editor-surface')

    tapAt(surface, 0.1, 0.1)
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('tocar el fondo con cambios no cierra: pregunta', async () => {
    const { user, onClose } = await renderSheet(FULL_SETTINGS)
    await user.click(screen.getByRole('button', { name: 'Salen' }))
    const dialog = screen.getByRole('dialog', { name: 'Patentes' })
    const backdrop = dialog.parentElement?.querySelector('[data-headlessui-state]:not([role="dialog"])')

    await user.click(backdrop as Element)

    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('"Seguir editando" es lo primero que enfoca la pregunta', async () => {
    const { user } = await renderSheet(FULL_SETTINGS)
    await user.click(screen.getByRole('button', { name: 'Salen' }))

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByRole('button', { name: 'Seguir editando' })).toHaveFocus()
  })
})

describe('PlatesSheet: solo lectura', () => {
  it('se ve todo, deshabilitado y sin Guardar, Restablecer ni dibujo', async () => {
    const { user } = await renderSheet(FULL_SETTINGS, { canEdit: false })

    expect(screen.getByText(/Solo lectura\. Cambiar la lectura de patentes requiere el permiso de análisis en cámaras/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir el portón' })).toBeDisabled()
    expect(pressed('Solo registrar')).toBe(true)
    expect(screen.queryByRole('button', SAVE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restablecer' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Editar (zona|línea)/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Punto/ })).not.toBeInTheDocument()
    expect(screen.getByText(/1 zona · solo lee/)).toBeInTheDocument()

    await openAdvanced(user)
    expect(screen.getByLabelText('Veces por segundo')).toBeDisabled()
    expect(screen.getAllByRole('button', { name: 'Cerrar' }).length).toBeGreaterThan(0)
  })

  it('cerrar no pregunta nada', async () => {
    const { onClose } = await renderSheet(FULL_SETTINGS, { canEdit: false })

    await userEvent.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con el permiso ofrece guardar, restablecer y editar', async () => {
    await renderSheet(null)

    expect(screen.queryByText(/Solo lectura/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', SAVE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restablecer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Editar zona de lectura' })).toBeInTheDocument()
  })
})

describe('PlatesSheet: cuenta los vehículos del acceso', () => {
  const COUNTS = { name: 'Cuenta los vehículos del acceso' }

  it('sin configuración está apagado, con su ayuda, y no viaja al guardar', async () => {
    const { user } = await renderSheet(null)

    expect(screen.getByRole('switch', COUNTS)).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('Úsalo solo en la cámara del portón; las exteriores ven la calle.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', SAVE))
    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register' })
  })

  it('al encenderlo viaja countsTraffic true junto al resto de la configuración', async () => {
    const { user } = await renderSheet({ action: 'register', direction: 'both', directionLine: LINE })

    await user.click(screen.getByRole('switch', COUNTS))
    expect(screen.getByRole('switch', COUNTS)).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register', direction: 'both', countsTraffic: true, directionLine: LINE })
  })

  it('carga encendido, y al apagarlo se guarda sin la clave (ausente = no cuenta)', async () => {
    const { user } = await renderSheet({ action: 'register', countsTraffic: true })

    expect(screen.getByRole('switch', COUNTS)).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('switch', COUNTS))
    await user.click(screen.getByRole('button', SAVE))

    await waitFor(() => expect(cameraApi.updateCameraLprSettings).toHaveBeenCalledTimes(1))
    expect(lastSavedPayload()).toEqual({ action: 'register' })
  })

  it('sin permiso para editar queda deshabilitado', async () => {
    await renderSheet({ action: 'register', countsTraffic: true }, { canEdit: false })

    expect(screen.getByRole('switch', COUNTS)).toBeDisabled()
    expect(screen.getByRole('switch', COUNTS)).toHaveAttribute('aria-checked', 'true')
  })
})

describe('PlatesSheet: recarga automática', () => {
  it('no vuelve a pedir la configuración al recuperar la conexión ni al volver a la ventana', async () => {
    const { queryClient } = await renderSheet({ action: 'register' })
    const query = queryClient.getQueryCache().findAll({ queryKey: ['camera-lpr-settings'] })[0]
    const options = query?.observers[0]?.options
    expect(options?.refetchOnReconnect).toBe(false)
    expect(options?.refetchOnWindowFocus).toBe(false)
  })
})
