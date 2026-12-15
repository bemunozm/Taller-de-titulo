import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/renderWithProviders'
import { SettingsView } from './SettingsView'

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[], roles: [] as string[], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    hasAnyPermission: (...permissions: string[]) =>
      permissions.some((permission) => permissionsState.permissions.includes(permission)),
    hasAllPermissions: (...permissions: string[]) =>
      permissions.every((permission) => permissionsState.permissions.includes(permission)),
    hasRole: (role: string) => permissionsState.roles.includes(role),
    hasAnyRole: (...roles: string[]) => roles.some((role) => permissionsState.roles.includes(role)),
    isSuperAdmin: permissionsState.isSuperAdmin,
    userPermissions: permissionsState.permissions,
    user: undefined,
    isLoading: false,
  }),
}))

const api = vi.hoisted(() => ({
  listCameras: vi.fn(),
  getCamerasStatus: vi.fn(),
  listUnits: vi.fn(),
  listFamilies: vi.fn(),
  listHouseholdInvitations: vi.fn(),
  getUsers: vi.fn(),
  listRoles: vi.fn(),
  listAnomalies: vi.fn(),
  getAuditStats: vi.fn(),
  getSystemLogStats: vi.fn(),
}))
vi.mock('@/api/CameraAPI', () => ({ listCameras: api.listCameras, getCamerasStatus: api.getCamerasStatus }))
vi.mock('@/api/UnitAPI', () => ({ listUnits: api.listUnits }))
vi.mock('@/api/FamilyAPI', () => ({ listFamilies: api.listFamilies }))
vi.mock('@/api/HouseholdInvitationAPI', () => ({ listHouseholdInvitations: api.listHouseholdInvitations }))
vi.mock('@/api/UserAPI', () => ({ getUsers: api.getUsers }))
vi.mock('@/api/RoleAPI', () => ({ listRoles: api.listRoles }))
vi.mock('@/api/DetectionsAPI', () => ({ listAnomalies: api.listAnomalies }))
vi.mock('@/api/AuditAPI', () => ({ getAuditStats: api.getAuditStats }))
vi.mock('@/api/LogsAPI', () => ({ getSystemLogStats: api.getSystemLogStats }))

// Permisos del Administrador del condominio (sin logs.read: los logs son de plataforma).
const ADMIN_PERMISSIONS = [
  'admin.dashboard',
  'cameras.read',
  'cameras.update',
  'users.read',
  'users.update',
  'families.read',
  'units.read',
  'roles.read',
  'audit.read',
  'detections.read',
]
const ADMIN_ROLES = ['Administrador']

function sessionAs(permissions: string[], roles: string[], isSuperAdmin = false) {
  permissionsState.permissions = permissions
  permissionsState.roles = roles
  permissionsState.isSuperAdmin = isSuperAdmin
}

function row(name: RegExp) {
  return screen.getByRole('link', { name })
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionAs([], [])
  api.listCameras.mockResolvedValue(Array.from({ length: 6 }, (_, index) => ({ id: String(index), name: `Cam ${index}` })))
  api.getCamerasStatus.mockResolvedValue({
    cameras: [
      { id: '0', state: 'working' },
      { id: '1', state: 'degraded' },
      { id: '2', state: 'idle' },
    ],
  })
  api.listUnits.mockResolvedValue({
    items: [],
    total: 64,
    counts: { all: 64, occupied: 58, available: 5, inactive: 1, deleted: 0 },
    page: 1,
    limit: 1,
  })
  api.listFamilies.mockResolvedValue({
    items: [],
    total: 58,
    counts: { all: 58, withUnit: 56, withoutUnit: 2, inactive: 1, deleted: 3 },
    page: 1,
    limit: 1,
  })
  api.listHouseholdInvitations.mockResolvedValue({ items: [], total: 3, page: 1, limit: 1 })
  api.getUsers.mockResolvedValue({
    items: [],
    total: 142,
    counts: { all: 142, active: 128, pending: 9, disabled: 4, anonymized: 1 },
    page: 1,
    limit: 1,
    view: 'detail',
  })
  api.listRoles.mockResolvedValue(new Array(6).fill({}))
  api.listAnomalies.mockResolvedValue({ items: [], total: 2 })
  api.getAuditStats.mockResolvedValue({ totalLogs: 312 })
  api.getSystemLogStats.mockResolvedValue({ errorCount: 4 })
})

describe('SettingsView: filas según permisos', () => {
  it('el Administrador ve las filas de su condominio y no los registros técnicos (son de plataforma)', () => {
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    for (const name of [/Unidades/, /Familias/, /Usuarios/, /Cámaras/, /Roles y permisos/, /Trazabilidad/, /Auditoría/, /Métricas/]) {
      expect(row(name)).toBeInTheDocument()
    }
    expect(screen.queryByRole('link', { name: /Registros técnicos/ })).not.toBeInTheDocument()
  })

  it('un rol con logs.read que no es super-admin tampoco ve los registros técnicos', () => {
    sessionAs([...ADMIN_PERMISSIONS, 'logs.read'], ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    expect(screen.queryByRole('link', { name: /Registros técnicos/ })).not.toBeInTheDocument()
  })

  it('el super-admin sí los ve, en /settings/logs', () => {
    sessionAs([...ADMIN_PERMISSIONS, 'logs.read'], ['Super Administrador'], true)
    renderWithProviders(<SettingsView />)

    expect(row(/Registros técnicos/)).toHaveAttribute('href', '/settings/logs')
  })

  it('agrupa las filas en El condominio, Seguridad y Registros', () => {
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    const condominium = screen.getByRole('region', { name: 'El condominio' })
    expect(within(condominium).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/settings/units',
      '/settings/families',
      '/settings/users',
    ])
    const security = screen.getByRole('region', { name: 'Seguridad' })
    expect(within(security).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/settings/cameras',
      '/settings/roles',
    ])
    const records = screen.getByRole('region', { name: 'Registros' })
    expect(within(records).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/traceability',
      '/settings/audit',
      '/metrics',
    ])
  })

  it('sin users.update no se ofrece Usuarios, y con cameras.read solo no se ofrece Cámaras (la ruta pide cameras.update)', () => {
    sessionAs(['users.read', 'cameras.read', 'units.read'], [])
    renderWithProviders(<SettingsView />)

    expect(screen.queryByRole('link', { name: /Usuarios/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Cámaras/ })).not.toBeInTheDocument()
    expect(row(/Unidades/)).toBeInTheDocument()
  })

  it('un grupo sin filas visibles no se muestra', () => {
    sessionAs(['units.read'], [])
    renderWithProviders(<SettingsView />)

    expect(screen.getByRole('region', { name: 'El condominio' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Seguridad' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Registros' })).not.toBeInTheDocument()
  })

  it('Trazabilidad exige el rol de personal además del permiso, como su ruta', () => {
    sessionAs(['detections.read', 'audit.read'], ['Desarrollador'])
    renderWithProviders(<SettingsView />)

    expect(screen.queryByRole('link', { name: /Trazabilidad/ })).not.toBeInTheDocument()
    expect(row(/Auditoría/)).toBeInTheDocument()
  })

  it('Métricas exige admin.dashboard y rol administrador', () => {
    sessionAs(['admin.dashboard'], ['Desarrollador'])
    renderWithProviders(<SettingsView />)

    expect(screen.queryByRole('link', { name: /Métricas/ })).not.toBeInTheDocument()
  })

  it('Reconocimiento en el acceso solo aparece con biometrics.review, en Seguridad y con su etiqueta "En prueba"', () => {
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    const { unmount } = renderWithProviders(<SettingsView />)
    expect(screen.queryByRole('link', { name: /Reconocimiento en el acceso/ })).not.toBeInTheDocument()
    unmount()

    sessionAs([...ADMIN_PERMISSIONS, 'biometrics.review'], ADMIN_ROLES)
    renderWithProviders(<SettingsView />)
    const entry = row(/Reconocimiento en el acceso/)
    expect(entry).toHaveAttribute('href', '/settings/face-recognition')
    expect(entry).toHaveTextContent('En prueba')
    expect(entry).toHaveTextContent('Revisa lo que identificó el sistema en el acceso, mide si acierta y detecta rostros duplicados.')
    const security = screen.getByRole('region', { name: 'Seguridad' })
    expect(within(security).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/settings/cameras', '/settings/roles', '/settings/face-recognition'])
  })

  it('sin ningún módulo muestra el estado vacío', () => {
    renderWithProviders(<SettingsView />)

    expect(screen.getByRole('heading', { name: 'Tu cuenta no administra ningún módulo' })).toBeInTheDocument()
    expect(screen.getByText('Pídele a la administración que revise los permisos de tu rol.')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})

describe('SettingsView: dato real por fila', () => {
  it('muestra el dato de cada módulo con su endpoint', async () => {
    sessionAs([...ADMIN_PERMISSIONS, 'logs.read'], ['Super Administrador'], true)
    renderWithProviders(<SettingsView />)

    expect(await within(row(/Unidades/)).findByText('64 · 58 ocupadas')).toBeInTheDocument()
    expect(await within(row(/Familias/)).findByText('58')).toBeInTheDocument()
    expect(await within(row(/Usuarios/)).findByText('142')).toBeInTheDocument()
    expect(await within(row(/Roles y permisos/)).findByText('6 roles')).toBeInTheDocument()
    expect(await within(row(/Trazabilidad/)).findByText('2 alertas abiertas')).toBeInTheDocument()
    expect(await within(row(/Auditoría/)).findByText('312 hoy')).toBeInTheDocument()
    expect(await within(row(/Registros técnicos/)).findByText('4 errores hoy')).toBeInTheDocument()
    expect(within(row(/Métricas/)).queryByText(/\d/)).not.toBeInTheDocument()
  })

  it('Cámaras: total y las que tienen fallas, con el aviso en advertencia', async () => {
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    const cameras = row(/Cámaras/)
    expect(await within(cameras).findByText('1 con fallas')).toHaveClass('text-warning')
    expect(cameras).toHaveTextContent('6 · 1 con fallas')
  })

  it('Cámaras: sin /cameras/status muestra solo el total', async () => {
    api.getCamerasStatus.mockRejectedValue(new Error('403'))
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    expect(await within(row(/Cámaras/)).findByText('6')).toBeInTheDocument()
    expect(within(row(/Cámaras/)).queryByText(/con fallas/)).not.toBeInTheDocument()
  })

  it('mientras carga muestra un marcador y no un dato inventado', async () => {
    api.listFamilies.mockReturnValue(new Promise(() => undefined))
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    expect(within(row(/Familias/)).getByRole('status')).toHaveAttribute('aria-busy', 'true')
  })

  it('si una consulta falla la fila sigue funcionando, sin dato, sin alerta y sin aviso', async () => {
    api.listFamilies.mockRejectedValue(new Error('boom'))
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    await waitFor(() => expect(api.listFamilies).toHaveBeenCalled())
    await within(row(/Usuarios/)).findByText('142')
    const families = row(/Familias/)
    expect(families).toHaveAttribute('href', '/settings/families')
    expect(within(families).queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Unidades y Familias leen los conteos del listado con una sola fila (limit=1)', async () => {
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    await within(row(/Familias/)).findByText('58')
    expect(api.listUnits).toHaveBeenCalledWith({ limit: 1 })
    expect(api.listFamilies).toHaveBeenCalledWith({ limit: 1 })
  })

  it('Familias: quien aprueba invitaciones (users.create) ve cuántas solicitudes esperan, en advertencia', async () => {
    sessionAs([...ADMIN_PERMISSIONS, 'users.create'], ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    expect(await within(row(/Familias/)).findByText('3 solicitudes por aprobar')).toBeInTheDocument()
    expect(api.listHouseholdInvitations).toHaveBeenCalledWith({ status: 'pending', limit: 1 })
  })

  it('Familias: sin users.create no pide las solicitudes y solo muestra el total', async () => {
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    await within(row(/Familias/)).findByText('58')
    expect(api.listHouseholdInvitations).not.toHaveBeenCalled()
    expect(within(row(/Familias/)).queryByText(/solicitud/)).not.toBeInTheDocument()
  })

  it('Familias: si el conteo de solicitudes falla, la fila sigue mostrando el total', async () => {
    api.listHouseholdInvitations.mockRejectedValue(new Error('caído'))
    sessionAs([...ADMIN_PERMISSIONS, 'users.create'], ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    expect(await within(row(/Familias/)).findByText('58')).toBeInTheDocument()
    expect(within(row(/Familias/)).queryByText(/solicitud/)).not.toBeInTheDocument()
  })

  it('no pide un dato sin el permiso de su endpoint (Unidades sin units.read)', async () => {
    sessionAs(ADMIN_PERMISSIONS.filter((permission) => permission !== 'units.read'), ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    await within(row(/Familias/)).findByText('58')
    expect(api.listUnits).not.toHaveBeenCalled()
    expect(api.getSystemLogStats).not.toHaveBeenCalled()
  })

  it('sin alertas abiertas lo dice con palabras', async () => {
    api.listAnomalies.mockResolvedValue({ items: [], total: 0 })
    sessionAs(ADMIN_PERMISSIONS, ADMIN_ROLES)
    renderWithProviders(<SettingsView />)

    expect(await within(row(/Trazabilidad/)).findByText('Sin alertas abiertas')).toBeInTheDocument()
  })
})
