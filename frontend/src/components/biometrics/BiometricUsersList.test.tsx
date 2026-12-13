import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeBiometricUserRow } from '@/test/biometricsFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { AdminRevokeResult, BiometricUserPage, BiometricUserRow, ListBiometricUsersParams } from '@/types/biometrics'
import { BiometricUsersList } from './BiometricUsersList'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), delete: vi.fn() } }))

const api = vi.hoisted(() => ({
  listBiometricUsers: vi.fn<(params?: ListBiometricUsersParams) => Promise<BiometricUserPage>>(),
  revokeBiometricConsentForUser: vi.fn<(input: { userId: string; reason?: string; organizationId?: string }) => Promise<AdminRevokeResult>>(),
}))
vi.mock('@/api/BiometricsAPI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/BiometricsAPI')>()),
  listBiometricUsers: api.listBiometricUsers,
  revokeBiometricConsentForUser: api.revokeBiometricConsentForUser,
}))

const media = vi.hoisted(() => ({ isDesktop: true, isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ isSuperAdmin: media.isSuperAdmin }) }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.isDesktop }))

const ORG = { id: 'org-1', name: 'Condominio Los Aromos' }
const MARCELA = makeBiometricUserRow({ userId: 'u-marcela', name: 'Marcela Díaz', organization: ORG, unit: { id: 'un-22', identifier: '22' }, family: { id: 'f-1', name: 'Familia Díaz Soto' }, consentGrantedAt: '2026-12-10T14:00:00.000Z', activePoses: 5, enrolled: true })
const PEDRO = makeBiometricUserRow({ userId: 'u-pedro', name: 'Pedro Soto', organization: ORG, unit: { id: 'un-4', identifier: 'A-101' }, family: null, consentGrantedAt: '2026-12-10T15:00:00.000Z', activePoses: 3, enrolled: true })
const CAROLINA = makeBiometricUserRow({ userId: 'u-carolina', name: 'Carolina Fuentes', organization: ORG, unit: null, family: null, consentGrantedAt: '2026-12-09T15:00:00.000Z', activePoses: 1, enrolled: false })

function page(items: BiometricUserRow[], total = items.length, pageNumber = 1): BiometricUserPage {
  return { items, total, page: pageNumber, limit: 25 }
}

function Probe() {
  const location = useLocation()
  return <div data-testid="url">{location.search}</div>
}

function renderList(search = '') {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/users" element={<BiometricUsersList />} />
      </Routes>
      <Probe />
    </>,
    { route: `/settings/users?view=face${search}` },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  media.isDesktop = true
  media.isSuperAdmin = false
  api.listBiometricUsers.mockResolvedValue(page([MARCELA, PEDRO, CAROLINA]))
  api.revokeBiometricConsentForUser.mockResolvedValue({ userId: PEDRO.userId, revoked: true, purgedEnrollments: 3 })
})

describe('BiometricUsersList: lista', () => {
  it('muestra el encabezado, a cada persona con su fecha, sus tomas y su estado, y ninguna imagen', async () => {
    renderList()

    expect(await screen.findByRole('heading', { name: 'Registro de rostro' })).toBeInTheDocument()
    expect(screen.getByText('Personas que autorizaron el registro. No se muestran imágenes.')).toBeInTheDocument()

    const list = await screen.findByRole('list', { name: 'Personas con registro de rostro' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(within(list).getByRole('button', { name: /^Marcela Díaz, Casa 22 · Familia Díaz Soto, autorizó el 10 dic 2026, 5 de 5 tomas, Completo$/ })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: /^Carolina Fuentes, Sin hogar asignado, autorizó el 9 dic 2026, 1 de 5 tomas, Incompleto$/ })).toBeInTheDocument()
    expect(within(rows[1]).getByText('Completo')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Incompleto')).toBeInTheDocument()
    expect(screen.getByText('Mostrando 3 de 3 personas')).toBeInTheDocument()
    expect(document.querySelector('img')).toBeNull()
  })

  it('mientras carga anuncia el estado', () => {
    api.listBiometricUsers.mockReturnValue(new Promise(() => undefined))
    renderList()

    expect(screen.getByText('Cargando el registro de rostro')).toBeInTheDocument()
  })

  it('sin personas dice que nadie ha autorizado todavía', async () => {
    api.listBiometricUsers.mockResolvedValue(page([]))
    renderList()

    expect(await screen.findByText('Nadie ha autorizado el registro de su rostro todavía.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Personas con registro de rostro' })).not.toBeInTheDocument()
  })

  it('si falla muestra el mensaje de la API y reintenta', async () => {
    api.listBiometricUsers.mockRejectedValueOnce(new ApiError('No tienes permiso para ver los registros de rostro.', 403))
    renderList()

    expect(await screen.findByRole('alert')).toHaveTextContent('No tienes permiso para ver los registros de rostro.')
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('list', { name: 'Personas con registro de rostro' })).toBeInTheDocument()
    expect(api.listBiometricUsers).toHaveBeenCalledTimes(2)
  })

  it('un error técnico del servidor al cargar no se muestra crudo', async () => {
    api.listBiometricUsers.mockRejectedValueOnce(new ApiError('Internal server error', 500))
    renderList()

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar la lista.')
    expect(screen.queryByText('Internal server error')).not.toBeInTheDocument()
  })

  it('la segunda línea de la fila es corta ("5/5 tomas · 10 dic") para no truncarse en 360 px', async () => {
    renderList()

    const row = await screen.findByRole('button', { name: /^Marcela Díaz/ })
    expect(within(row).getByText('5/5 tomas · 10 dic')).toBeInTheDocument()
  })

  it('pagina en el servidor y guarda la página en la URL', async () => {
    api.listBiometricUsers.mockImplementation(async (params) => (params?.page === 2 ? page([CAROLINA], 26, 2) : page([MARCELA, PEDRO], 26)))
    renderList()

    expect(await screen.findByText('Mostrando 2 de 26 personas')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }))

    expect(await screen.findByRole('button', { name: /^Carolina Fuentes/ })).toBeInTheDocument()
    expect(api.listBiometricUsers).toHaveBeenLastCalledWith({ page: 2, limit: 25 })
    expect(screen.getByTestId('url').textContent).toContain('page=2')
  })
})

describe('BiometricUsersList: detalle y revocar', () => {
  it('elegir una fila abre su detalle con la fecha completa, las tomas y el estado, sin confirmar todavía', async () => {
    renderList()

    await userEvent.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))

    const detail = await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })
    expect(within(detail).getByText('10 de diciembre de 2026')).toBeInTheDocument()
    expect(within(detail).getByText('3 de 5')).toBeInTheDocument()
    expect(within(detail).getByRole('button', { name: 'Revocar el registro' })).toBeInTheDocument()
    expect(within(detail).queryByText('¿Revocar el registro de Pedro Soto?')).not.toBeInTheDocument()
    expect(screen.getByTestId('url').textContent).toContain('person=u-pedro')
  })

  it('pide confirmación en el panel con lo que se borra y revoca con el motivo; la fila desaparece y el panel se cierra', async () => {
    const user = userEvent.setup()
    api.listBiometricUsers.mockResolvedValueOnce(page([MARCELA, PEDRO, CAROLINA])).mockResolvedValue(page([MARCELA, CAROLINA]))
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))

    expect(within(detail).getByRole('heading', { name: '¿Revocar el registro de Pedro Soto?' })).toBeInTheDocument()
    expect(within(detail).getByText(/Se borran sus 3 tomas y su autorización queda revocada\. La persona puede volver a registrarse\. Queda anotado en la auditoría\./)).toBeInTheDocument()
    await user.type(within(detail).getByLabelText('Motivo (opcional)'), 'Lo pidió por correo')
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))

    await waitFor(() => expect(api.revokeBiometricConsentForUser).toHaveBeenCalledWith({ userId: 'u-pedro', reason: 'Lo pidió por correo', organizationId: 'org-1' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Pedro Soto/ })).not.toBeInTheDocument())
    expect(screen.queryByRole('complementary', { name: 'Detalle de Pedro Soto' })).not.toBeInTheDocument()
    expect(screen.getByText('Revocaste el registro de Pedro Soto. Se borraron sus 3 tomas y su autorización quedó revocada.')).toBeInTheDocument()
    expect(screen.getByTestId('url').textContent).not.toContain('person=')
  })

  it('en la fila no hay un botón Revocar (se revoca desde el panel); sin motivo no manda ninguno', async () => {
    const user = userEvent.setup()
    renderList()

    expect(await screen.findByRole('button', { name: /^Marcela Díaz/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revocar el registro de Marcela Díaz' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^Marcela Díaz/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Marcela Díaz' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    expect(within(detail).getByRole('heading', { name: '¿Revocar el registro de Marcela Díaz?' })).toBeInTheDocument()
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))

    await waitFor(() => expect(api.revokeBiometricConsentForUser).toHaveBeenCalledWith({ userId: 'u-marcela', reason: undefined, organizationId: 'org-1' }))
  })

  it('respeta el largo máximo del motivo y avisa que no se escriban datos sensibles', async () => {
    const user = userEvent.setup()
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Marcela Díaz/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Marcela Díaz' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))

    expect(within(detail).getByLabelText('Motivo (opcional)')).toHaveAttribute('maxlength', '300')
    expect(within(detail).getByText('No escribas datos de salud ni otros datos sensibles.')).toBeInTheDocument()
  })

  it('"Volver" cancela sin revocar y deja el detalle', async () => {
    const user = userEvent.setup()
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    await user.click(within(detail).getByRole('button', { name: 'Volver' }))

    expect(api.revokeBiometricConsentForUser).not.toHaveBeenCalled()
    expect(within(detail).queryByRole('heading', { name: '¿Revocar el registro de Pedro Soto?' })).not.toBeInTheDocument()
    expect(within(detail).getByRole('button', { name: 'Revocar el registro' })).toBeInTheDocument()
  })

  it('si la API falla muestra su mensaje en línea y deja la confirmación abierta', async () => {
    const user = userEvent.setup()
    api.revokeBiometricConsentForUser.mockRejectedValue(new ApiError('Esa persona no tiene un registro de rostro en este condominio.', 404))
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))

    expect(await within(detail).findByText('Esa persona no tiene un registro de rostro en este condominio.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Pedro Soto/ })).toBeInTheDocument()
    expect(within(detail).getByRole('button', { name: 'Sí, revocar' })).toBeEnabled()
  })

  it('un error técnico del servidor al revocar se reemplaza por un mensaje en español', async () => {
    const user = userEvent.setup()
    api.revokeBiometricConsentForUser.mockRejectedValue(new ApiError('Internal server error', 500))
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))

    expect(await within(detail).findByText('No pudimos revocar el registro. Inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText('Internal server error')).not.toBeInTheDocument()
  })

  it('un ?person= con solo el id de la persona (enlace desde Reconocimiento en el acceso) abre su detalle', async () => {
    renderList('&person=u-pedro')

    expect(await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Pedro Soto/ })).toHaveAttribute('aria-pressed', 'true')
  })

  describe('persona fuera de la página cargada (enlace desde Duplicados)', () => {
    const LEJANA = makeBiometricUserRow({ userId: 'u-lejana', name: 'Elena Lejana', organization: ORG, unit: { id: 'un-90', identifier: '90' }, family: { id: 'f-9', name: 'Familia Lejana' }, activePoses: 4, enrolled: true })
    const PEOPLE = [MARCELA, PEDRO, CAROLINA, LEJANA]
    // La página 1 solo trae a las tres primeras; con `userId` el servidor deja solo a esa persona (o ninguna si ya no tiene consentimiento).
    const serverWith = (people: BiometricUserRow[]) =>
      api.listBiometricUsers.mockImplementation(async (params) => {
        if (params?.userId) {
          const rows = people.filter((row) => row.userId === params.userId)
          return page(rows, rows.length)
        }
        return page([MARCELA, PEDRO, CAROLINA], 26)
      })

    it('la consulta por userId abre su detalle sin el aviso', async () => {
      serverWith(PEOPLE)
      renderList('&person=u-lejana')

      expect(await screen.findByRole('complementary', { name: 'Detalle de Elena Lejana' })).toBeInTheDocument()
      expect(screen.queryByText('No encontramos a esa persona en esta página de la lista.')).not.toBeInTheDocument()
      expect(api.listBiometricUsers).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-lejana' }))
      expect(screen.getByTestId('url').textContent).toContain('person=u-lejana')
    })

    it('con la clave completa persona.condominio también la encuentra', async () => {
      serverWith(PEOPLE)
      renderList('&person=u-lejana.org-1')

      expect(await screen.findByRole('complementary', { name: 'Detalle de Elena Lejana' })).toBeInTheDocument()
      expect(api.listBiometricUsers).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-lejana' }))
    })

    it('si la persona está en la página no hace la consulta por userId', async () => {
      serverWith(PEOPLE)
      renderList('&person=u-pedro')

      expect(await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })).toBeInTheDocument()
      expect(api.listBiometricUsers).not.toHaveBeenCalledWith(expect.objectContaining({ userId: expect.anything() }))
    })

    it('si la consulta por userId tampoco la trae (persona revocada) avisa, y no antes de que termine', async () => {
      serverWith([])
      renderList('&person=u-lejana')

      expect(await screen.findByText('No encontramos a esa persona en esta página de la lista.')).toBeInTheDocument()
      expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    })

    it('mientras la consulta por userId está en curso no muestra el aviso', async () => {
      let release: (value: BiometricUserPage) => void = () => undefined
      api.listBiometricUsers.mockImplementation((params) => {
        if (params?.userId) return new Promise<BiometricUserPage>((resolve) => { release = resolve })
        return Promise.resolve(page([MARCELA, PEDRO, CAROLINA], 26))
      })
      renderList('&person=u-lejana')

      await screen.findByRole('list', { name: 'Personas con registro de rostro' })
      await waitFor(() => expect(api.listBiometricUsers).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-lejana' })))
      expect(screen.queryByText('No encontramos a esa persona en esta página de la lista.')).not.toBeInTheDocument()
      release(page([LEJANA], 1))
      expect(await screen.findByRole('complementary', { name: 'Detalle de Elena Lejana' })).toBeInTheDocument()
    })
  })

  it('un ?person= que no está en la lista avisa, conserva el parámetro y no deja un panel vacío hasta cerrar el aviso', async () => {
    const user = userEvent.setup()
    renderList('&person=desconocido')

    await screen.findByRole('list', { name: 'Personas con registro de rostro' })
    expect(await screen.findByText('No encontramos a esa persona en esta página de la lista.')).toBeInTheDocument()
    expect(screen.getByTestId('url').textContent).toContain('person=desconocido')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cerrar aviso' }))
    await waitFor(() => expect(screen.getByTestId('url').textContent).not.toContain('person='))
    expect(screen.queryByText('No encontramos a esa persona en esta página de la lista.')).not.toBeInTheDocument()
  })

  it('en celular el detalle y la confirmación van en una hoja', async () => {
    media.isDesktop = false
    const user = userEvent.setup()
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))
    const sheet = await screen.findByRole('dialog')
    await user.click(within(sheet).getByRole('button', { name: 'Revocar el registro' }))

    expect(within(sheet).getByRole('heading', { name: '¿Revocar el registro de Pedro Soto?' })).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Sí, revocar' })).toBeInTheDocument()
  })
})

describe('BiometricUsersList: hogar y condominio', () => {
  const OTHER_ORG = { id: 'org-2', name: 'Condominio Las Palmas' }

  it('bajo el nombre muestra la casa y la familia, solo la casa, o que no tiene hogar', async () => {
    renderList()

    const marcela = await screen.findByRole('button', { name: /^Marcela Díaz/ })
    expect(within(marcela).getByText('Casa 22 · Familia Díaz Soto')).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: /^Pedro Soto/ })).getByText('A-101')).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: /^Carolina Fuentes/ })).getByText('Sin hogar asignado')).toBeInTheDocument()
  })

  it('el detalle tiene la fila Hogar', async () => {
    const user = userEvent.setup()
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Marcela Díaz/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Marcela Díaz' })

    expect(within(detail).getByText('Hogar')).toBeInTheDocument()
    expect(within(detail).getByText('Casa 22 · Familia Díaz Soto')).toBeInTheDocument()
  })

  it('con un solo condominio y un administrador de condominio no agrega nada del condominio', async () => {
    const user = userEvent.setup()
    renderList()

    await user.click(await screen.findByRole('button', { name: /^Pedro Soto/ }))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Pedro Soto' })

    expect(screen.queryByText('Condominio')).not.toBeInTheDocument()
    expect(screen.queryByText('Condominio Los Aromos')).not.toBeInTheDocument()
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    expect(within(detail).getByRole('heading', { name: '¿Revocar el registro de Pedro Soto?' })).toBeInTheDocument()
  })

  it('con personas de más de un condominio muestra la columna, la fila del detalle y lo nombra al revocar', async () => {
    const user = userEvent.setup()
    const lucia = makeBiometricUserRow({ userId: 'u-lucia', name: 'Lucía Rojas', organization: OTHER_ORG, unit: null, family: null })
    api.listBiometricUsers.mockResolvedValue(page([MARCELA, lucia]))
    renderList()

    const row = await screen.findByRole('button', { name: /^Lucía Rojas/ })
    expect(screen.getByText('Condominio')).toBeInTheDocument()
    expect(within(row).getAllByText('Condominio Las Palmas').length).toBeGreaterThan(0)
    expect(row).toHaveAccessibleName(/^Lucía Rojas, Sin hogar asignado, Condominio Las Palmas, autorizó el/)

    await user.click(row)
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Lucía Rojas' })
    expect(within(detail).getByText('Condominio Las Palmas')).toBeInTheDocument()
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    expect(within(detail).getByRole('heading', { name: '¿Revocar el registro de Lucía Rojas en Condominio Las Palmas?' })).toBeInTheDocument()
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))

    await waitFor(() => expect(api.revokeBiometricConsentForUser).toHaveBeenCalledWith({ userId: 'u-lucia', reason: undefined, organizationId: 'org-2' }))
  })

  it('el super administrador ve el condominio aunque la lista traiga uno solo', async () => {
    media.isSuperAdmin = true
    renderList()

    expect(await screen.findByText('Condominio')).toBeInTheDocument()
    expect(screen.getAllByText('Condominio Los Aromos').length).toBeGreaterThan(0)
  })

  it('la misma cuenta en dos condominios son dos filas y se abre solo la elegida', async () => {
    const user = userEvent.setup()
    const first = makeBiometricUserRow({ userId: 'u-ana', name: 'Ana Pérez', organization: ORG })
    const second = makeBiometricUserRow({ userId: 'u-ana', name: 'Ana Pérez', organization: OTHER_ORG })
    api.listBiometricUsers.mockResolvedValue(page([first, second]))
    renderList()

    const rows = await screen.findAllByRole('button', { name: /^Ana Pérez/ })
    expect(rows).toHaveLength(2)
    await user.click(rows[1])

    expect(rows[1]).toHaveAttribute('aria-pressed', 'true')
    expect(rows[0]).toHaveAttribute('aria-pressed', 'false')
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Ana Pérez' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))
    await waitFor(() => expect(api.revokeBiometricConsentForUser).toHaveBeenCalledWith({ userId: 'u-ana', reason: undefined, organizationId: 'org-2' }))
  })

  it('con un backend anterior (sin condominio, unidad ni familia) no se rompe y revoca sin organizationId', async () => {
    const user = userEvent.setup()
    const legacy = makeBiometricUserRow({ userId: 'u-old', name: 'Nora Vega', organization: null, unit: null, family: null })
    api.listBiometricUsers.mockResolvedValue(page([legacy]))
    renderList()

    const row = await screen.findByRole('button', { name: /^Nora Vega/ })
    expect(within(row).getByText('Sin hogar asignado')).toBeInTheDocument()
    expect(screen.queryByText('Condominio')).not.toBeInTheDocument()
    await user.click(row)
    const detail = await screen.findByRole('complementary', { name: 'Detalle de Nora Vega' })
    await user.click(within(detail).getByRole('button', { name: 'Revocar el registro' }))
    await user.click(within(detail).getByRole('button', { name: 'Sí, revocar' }))

    await waitFor(() => expect(api.revokeBiometricConsentForUser).toHaveBeenCalledWith({ userId: 'u-old', reason: undefined, organizationId: undefined }))
  })

  it('super administrador con una fila sin condominio conocido tampoco rompe', async () => {
    media.isSuperAdmin = true
    api.listBiometricUsers.mockResolvedValue(page([makeBiometricUserRow({ userId: 'u-old', name: 'Nora Vega', organization: null })]))
    renderList()

    expect(await screen.findByRole('button', { name: /^Nora Vega/ })).toBeInTheDocument()
  })
})
