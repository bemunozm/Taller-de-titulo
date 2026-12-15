import { describe, expect, it } from 'vitest'
import { ROLE_ADMIN, ROLE_PORTERIA, makeCamera } from '@/test/cameraFixtures'
import {
  ROLES_REQUIRED_MESSAGE,
  SOURCE_INVALID_MESSAGE,
  SOURCE_REQUIRED_MESSAGE,
  buildCameraFormSchema,
  isCameraFormDirty,
  isValidSourceUrl,
  routeServerError,
  toCameraFormValues,
  toCreatePayload,
  toEditPayload,
  type CameraFormValues,
} from './cameraForm'

const VALID: CameraFormValues = {
  name: 'Patio',
  location: '',
  sourceUrl: 'rtsp://admin:clave@192.168.1.34:554/canal1',
  roleIds: [ROLE_ADMIN],
  organizationId: '',
}

describe('isValidSourceUrl', () => {
  it('acepta rtsp y rtsps con host', () => {
    expect(isValidSourceUrl('rtsp://usuario:clave@10.0.0.5/canal')).toBe(true)
    expect(isValidSourceUrl('RTSPS://camara.local:322/stream')).toBe(true)
  })

  it('rechaza otros esquemas, espacios y comillas', () => {
    expect(isValidSourceUrl('http://10.0.0.5/canal')).toBe(false)
    expect(isValidSourceUrl('rtsp://10.0.0.5/canal uno')).toBe(false)
    expect(isValidSourceUrl('rtsp://10.0.0.5/"x"')).toBe(false)
    expect(isValidSourceUrl('rtsp://')).toBe(false)
    expect(isValidSourceUrl('udp+mpegts://0.0.0.0:9000')).toBe(false)
  })
})

describe('buildCameraFormSchema', () => {
  const create = buildCameraFormSchema({ mode: 'create', requireCondominium: false })
  const edit = buildCameraFormSchema({ mode: 'edit', requireCondominium: false })

  const messages = (result: ReturnType<typeof create.safeParse>) =>
    result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)

  it('acepta un formulario completo', () => {
    expect(create.safeParse(VALID).success).toBe(true)
  })

  it('al crear exige nombre, dirección y un rol', () => {
    const result = create.safeParse({ ...VALID, name: '  ', sourceUrl: '', roleIds: [] })
    expect(messages(result)).toEqual([
      'name: Escribe un nombre.',
      `sourceUrl: ${SOURCE_REQUIRED_MESSAGE}`,
      `roleIds: ${ROLES_REQUIRED_MESSAGE}`,
    ])
  })

  it('valida rtsp:// o rtsps:// con un mensaje claro', () => {
    expect(messages(create.safeParse({ ...VALID, sourceUrl: 'http://10.0.0.1' }))).toEqual([`sourceUrl: ${SOURCE_INVALID_MESSAGE}`])
  })

  it('al editar la dirección vacía se acepta (conserva la guardada)', () => {
    expect(edit.safeParse({ ...VALID, sourceUrl: '' }).success).toBe(true)
    expect(messages(edit.safeParse({ ...VALID, sourceUrl: 'nada' }))).toEqual([`sourceUrl: ${SOURCE_INVALID_MESSAGE}`])
  })

  it('el super administrador debe elegir condominio al crear', () => {
    const scoped = buildCameraFormSchema({ mode: 'create', requireCondominium: true })
    expect(messages(scoped.safeParse(VALID))).toEqual(['organizationId: Selecciona el condominio'])
    expect(scoped.safeParse({ ...VALID, organizationId: 'org-1' }).success).toBe(true)
  })
})

describe('payloads', () => {
  it('crear no envía enableLpr ni enableGuardian ni active', () => {
    const payload = toCreatePayload({ ...VALID, location: ' Entrada ' }, false)
    expect(payload).toEqual({ name: 'Patio', location: 'Entrada', sourceUrl: VALID.sourceUrl, roleIds: [ROLE_ADMIN] })
    expect(Object.keys(payload)).not.toEqual(expect.arrayContaining(['enableLpr']))
    expect(payload).not.toHaveProperty('enableGuardian')
    expect(payload).not.toHaveProperty('active')
  })

  it('crear envía el condominio solo cuando corresponde', () => {
    expect(toCreatePayload({ ...VALID, organizationId: 'org-1' }, true)).toHaveProperty('organizationId', 'org-1')
    expect(toCreatePayload({ ...VALID, organizationId: 'org-1' }, false)).not.toHaveProperty('organizationId')
  })

  it('editar no envía organizationId ni las funciones, y conserva la dirección si no cambió', () => {
    const payload = toEditPayload({ ...VALID, sourceUrl: '', organizationId: 'org-1' }, { revealedSource: null })
    expect(payload).toEqual({ name: 'Patio', location: '', roleIds: [ROLE_ADMIN] })
    expect(payload).not.toHaveProperty('enableLpr')
    expect(payload).not.toHaveProperty('enableGuardian')
    expect(payload).not.toHaveProperty('organizationId')
  })

  it('editar envía la dirección solo si es distinta de la revelada', () => {
    expect(toEditPayload(VALID, { revealedSource: VALID.sourceUrl })).not.toHaveProperty('sourceUrl')
    expect(toEditPayload({ ...VALID, sourceUrl: 'rtsp://nueva/x' }, { revealedSource: VALID.sourceUrl })).toHaveProperty('sourceUrl', 'rtsp://nueva/x')
  })
})

describe('isCameraFormDirty', () => {
  const camera = makeCamera({ roles: [{ id: ROLE_ADMIN, name: 'Administrador' }] })
  const initial = toCameraFormValues(camera)

  it('sin cambios no hay nada que guardar', () => {
    expect(isCameraFormDirty({ ...initial }, initial, false)).toBe(false)
  })

  it('detecta nombre, lugar, roles y dirección', () => {
    expect(isCameraFormDirty({ ...initial, name: 'Otro' }, initial, false)).toBe(true)
    expect(isCameraFormDirty({ ...initial, location: 'x' }, initial, false)).toBe(true)
    expect(isCameraFormDirty({ ...initial, roleIds: [ROLE_ADMIN, ROLE_PORTERIA] }, initial, false)).toBe(true)
    expect(isCameraFormDirty({ ...initial, roleIds: [ROLE_PORTERIA] }, initial, false)).toBe(true)
    expect(isCameraFormDirty({ ...initial }, initial, true)).toBe(true)
  })

  it('el orden de los roles no cuenta', () => {
    const two = toCameraFormValues(makeCamera({ roles: [{ id: ROLE_ADMIN, name: 'A' }, { id: ROLE_PORTERIA, name: 'P' }] }))
    expect(isCameraFormDirty({ ...two, roleIds: [ROLE_PORTERIA, ROLE_ADMIN] }, two, false)).toBe(false)
  })
})

describe('routeServerError', () => {
  it('manda el error de roles al campo de roles', () => {
    expect(routeServerError('La cámara debe tener al menos un rol asignado para que alguien pueda verla.', 400)).toBe('roleIds')
  })

  it('manda los errores de la dirección al campo de la dirección', () => {
    expect(routeServerError('La URL de la fuente debe ser rtsp:// o rtsps:// con un host', 400)).toBe('sourceUrl')
    expect(routeServerError('Ya existe una cámara con esa dirección', 409)).toBe('sourceUrl')
  })

  it('un 403 o un error sin pista queda como aviso del formulario', () => {
    expect(routeServerError('No tienes permiso para encender, apagar ni cambiar el análisis de la cámara.', 403)).toBeNull()
    expect(routeServerError('Error al crear la cámara', 500)).toBeNull()
    expect(routeServerError('Algo salió mal', 400)).toBeNull()
  })
})
