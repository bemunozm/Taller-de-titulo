import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, PRIVACY_POLICY_VERSION, RETENTION_DAYS } from '@/helpers/privacyPolicy'
import { LEGAL_DOCUMENTS } from '@/legal/legalDocuments'
import { LEGAL_DOCUMENT_ROUTES, TERMS_VERSION, type LegalDocumentSlug } from '@/legal/legalVersions'
import { LegalDocumentView } from './LegalDocumentView'
import { LegalIndexView } from './LegalIndexView'

function renderDocument(slug: LegalDocumentSlug, route: string = LEGAL_DOCUMENT_ROUTES[slug]) {
  return renderWithProviders(
    <Routes>
      <Route path={LEGAL_DOCUMENT_ROUTES[slug]} element={<LegalDocumentView slug={slug} />} />
    </Routes>,
    { route },
  )
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('LegalDocumentView: política de privacidad', () => {
  it('el H1 del texto es el título de la página (una sola vez) y hay un solo h1', () => {
    renderDocument('privacidad')

    const h1 = screen.getAllByRole('heading', { level: 1 })
    expect(h1).toHaveLength(1)
    expect(h1[0]).toHaveTextContent('Política de privacidad del control de acceso del condominio')
    expect(document.title || document.querySelector('title')?.textContent).toContain('Política de privacidad')
  })

  it('muestra la versión y la vigencia como meta, no como texto suelto del documento', () => {
    renderDocument('privacidad')

    expect(screen.getAllByText(`Versión ${PRIVACY_POLICY_VERSION}`).length).toBeGreaterThan(0)
    // La fecha de vigencia sale de las constantes (no está "por completar").
    expect(screen.getAllByText(PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, { exact: false }).length).toBeGreaterThan(0)
    const main = document.getElementById('contenido') as HTMLElement
    expect(main).not.toHaveTextContent('borrador para revisión legal')
    expect(main).not.toHaveTextContent('Vigente desde:')
    expect(within(main).getByText(/^Marco:/)).toBeInTheDocument()
  })

  it('destaca el "Resumen en 1 minuto" arriba, fuera del índice, y el resto de las secciones van en el índice', () => {
    renderDocument('privacidad')

    const summary = screen.getByRole('region', { name: 'Resumen en 1 minuto' })
    expect(within(summary).getByRole('heading', { level: 2, name: 'Resumen en 1 minuto' })).toBeInTheDocument()
    expect(summary).toHaveTextContent('Quién decide sobre tus datos')

    const toc = screen.getByRole('navigation', { name: /Índice/ })
    expect(within(toc).getAllByRole('link')).toHaveLength(16)
    expect(within(toc).queryByRole('link', { name: /Resumen/ })).not.toBeInTheDocument()
    // Sin la cita legal al final del título del índice.
    expect(within(toc).getByRole('link', { name: /Tus derechos y cómo ejercerlos$/ })).toHaveAttribute('href', '#tus-derechos-y-como-ejercerlos')
  })

  it('cada entrada del índice apunta a una sección que existe, con encabezado', () => {
    renderDocument('privacidad')

    const toc = screen.getByRole('navigation', { name: /Índice/ })
    for (const link of within(toc).getAllByRole('link')) {
      const id = (link.getAttribute('href') ?? '').slice(1)
      const heading = document.getElementById(id)
      expect(heading, id).not.toBeNull()
      expect(heading?.tagName).toBe('H2')
    }
  })

  it('la tabla de plazos usa las constantes del backend y es una región desplazable con encabezados de columna', () => {
    renderDocument('privacidad')

    const retention = document.getElementById('cuanto-tiempo-conservamos-los-datos')?.closest('section') as HTMLElement
    const table = within(retention).getByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Plazo' })).toHaveAttribute('scope', 'col')
    const images = within(table).getByRole('row', { name: /^Imágenes: recortes y fotos de patentes/ })
    expect(images).toHaveTextContent(`${RETENTION_DAYS.images} días`)
    expect(within(table).getByRole('row', { name: /^Registro de auditoría/ })).toHaveTextContent(`${RETENTION_DAYS.audit} días`)
    expect(table.closest('[role="region"]')).toHaveClass('overflow-x-auto')
  })

  it('un dato que falta es un aviso "Por completar" visible; con VITE_LEGAL_PARTIES se completa', () => {
    const { unmount } = renderDocument('privacidad')
    expect(screen.getAllByText(/Por completar: Nombre de la comunidad/).length).toBeGreaterThan(0)
    expect(document.body).not.toHaveTextContent('{{')
    unmount()

    vi.stubEnv('VITE_LEGAL_PARTIES', '{"COMUNIDAD_NOMBRE":"Los Aromos","COMUNIDAD_RUT":"65.000.000-0"}')
    renderDocument('privacidad')
    expect(screen.queryByText(/Por completar: Nombre de la comunidad/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Por completar: RUT de la comunidad/)).not.toBeInTheDocument()
    expect(screen.getAllByText('Los Aromos').length).toBeGreaterThan(0)
    // Los demás datos siguen por completar.
    expect(screen.getAllByText(/Por completar: RUT del operador/).length).toBeGreaterThan(0)
  })

  it('un VITE_LEGAL_PARTIES inválido no rompe la página', () => {
    vi.stubEnv('VITE_LEGAL_PARTIES', '{esto no es json')
    renderDocument('privacidad')
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(screen.getAllByText(/Por completar:/).length).toBeGreaterThan(0)
  })

  it('los respaldos de VITE_PRIVACY_* completan el nombre de la comunidad y el correo (mailto)', () => {
    vi.stubEnv('VITE_PRIVACY_CONTROLLER_NAME', 'Comunidad San Lorenzo')
    vi.stubEnv('VITE_PRIVACY_CONTACT_EMAIL', 'privacidad@sanlorenzo.cl')
    renderDocument('privacidad')

    expect(screen.getAllByText('Comunidad San Lorenzo').length).toBeGreaterThan(0)
    const mail = screen.getAllByRole('link', { name: 'privacidad@sanlorenzo.cl' })
    expect(mail.length).toBeGreaterThan(0)
    expect(mail[0]).toHaveAttribute('href', 'mailto:privacidad@sanlorenzo.cl')
  })

  it('ninguna nota para revisión legal llega a la pantalla', () => {
    renderDocument('privacidad')
    expect(document.body).not.toHaveTextContent('Nota para revisión legal')
  })

  it('los enlaces entre documentos van a rutas de la aplicación', () => {
    renderDocument('privacidad')
    const links = screen.getAllByRole('link', { name: 'Condiciones del servicio para condominios' })
    expect(links[0]).toHaveAttribute('href', LEGAL_DOCUMENT_ROUTES.condominios)
  })

  it('el ancla antigua (#derechos) lleva a la sección actual', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    renderDocument('privacidad', '/privacy-policy#derechos')

    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('tus-derechos-y-como-ejercerlos'))
  })

  it('un hash desconocido o mal codificado no hace nada ni rompe', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    renderDocument('privacidad', '/privacy-policy#%E0')
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('el índice del celular se despliega y marca la sección actual', async () => {
    const user = userEvent.setup()
    renderDocument('privacidad')

    const toggle = screen.getByRole('button', { name: /Contenido/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const toc = screen.getByRole('navigation', { name: /Índice/ })
    expect(within(toc).getAllByRole('link')[0]).toHaveAttribute('aria-current', 'location')
  })

  it('trae el botón Imprimir, el enlace para saltar al contenido y los controles que no se imprimen', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
    const user = userEvent.setup()
    renderDocument('privacidad')

    expect(screen.getByRole('link', { name: 'Saltar al contenido' })).toHaveAttribute('href', '#contenido')
    expect(screen.getByRole('link', { name: 'Ir a Vigilia' })).toHaveAttribute('href', '/')
    await user.click(screen.getByRole('button', { name: 'Imprimir' }))
    expect(print).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Imprimir' })).toHaveClass('print:hidden')
    expect(screen.getByRole('link', { name: 'Volver arriba' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Documentos legales' })).toHaveAttribute('href', '/legal')
  })
})

describe.each(LEGAL_DOCUMENTS.map((document) => [document.slug, document] as const))('LegalDocumentView %s', (slug, definition) => {
  it('se ve sin sesión, con su título, su versión y sin notas ni llaves sin resolver', () => {
    renderDocument(slug)

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getAllByText(`Versión ${definition.version}`).length).toBeGreaterThan(0)
    expect(document.body).not.toHaveTextContent('Nota para revisión legal')
    expect(document.body).not.toHaveTextContent('{{')
    expect(document.body).not.toHaveTextContent('[[')
    expect(screen.getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(1)
  })
})

describe('LegalDocumentView: contratos y avisos', () => {
  it('los términos son la versión 1.0 que acepta la aplicación', () => {
    renderDocument('terminos')
    expect(screen.getAllByText(`Versión ${TERMS_VERSION}`).length).toBeGreaterThan(0)
  })

  it('el contrato (03) no inventa la fecha de vigencia: queda "por completar"', () => {
    renderDocument('condominios')
    expect(screen.getAllByText(/Por completar: Fecha de vigencia/).length).toBeGreaterThan(0)
  })

  it('los avisos (06) se imprimen una sección por hoja', () => {
    renderDocument('avisos')
    expect(document.querySelector('.legal-print-sheets')).not.toBeNull()
  })

  it('la autorización del rostro muestra sus casillas solo como dibujo', () => {
    renderDocument('autorizacion-biometrica')
    expect(screen.getAllByRole('img', { name: 'Casilla sin marcar' })).toHaveLength(2)
    expect(document.querySelector('input[type="checkbox"]')).toBeNull()
  })
})

describe('LegalIndexView', () => {
  it('lista los documentos públicos con título, para quién, versión y enlace', () => {
    renderWithProviders(<LegalIndexView />, { route: '/legal' })

    expect(screen.getByRole('heading', { level: 1, name: 'Documentos legales' })).toBeInTheDocument()
    for (const definition of LEGAL_DOCUMENTS) {
      const link = screen.getByRole('link', { name: definition.title })
      expect(link).toHaveAttribute('href', definition.route)
      const card = link.closest('li') as HTMLElement
      expect(card).toHaveTextContent(`Versión ${definition.version}`)
      expect(card).toHaveTextContent(definition.audience)
    }
    const publicGroup = screen.getByRole('region', { name: 'Para residentes, visitas y vecinos' })
    expect(within(publicGroup).getAllByRole('listitem')).toHaveLength(LEGAL_DOCUMENTS.filter((definition) => definition.public).length)
  })
})
