import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/renderWithProviders'
import { LegalBlocks } from './LegalBlocks'
import { classifyLegalHref } from './links'
import { parseBlocks } from './parser'
import { LegalRenderContext, type LegalRenderContextValue } from './renderContext'

const DOCUMENTS: Record<string, { route: string; title: string }> = {
  '04-contrato-de-encargo-de-tratamiento.md': { route: '/legal/contrato-de-encargo', title: 'Contrato de encargo de tratamiento' },
}

function renderMarkdown(source: string, overrides: Partial<LegalRenderContextValue> = {}) {
  const value: LegalRenderContextValue = {
    parties: {},
    embedded: false,
    resolveDocument: (fileName) => DOCUMENTS[fileName],
    ...overrides,
  }
  return renderWithProviders(
    <LegalRenderContext.Provider value={value}>
      <div data-testid="doc">
        <LegalBlocks blocks={parseBlocks(source)} />
      </div>
    </LegalRenderContext.Provider>,
  )
}

describe('LegalBlocks: construcciones', () => {
  it('títulos con numeración, párrafos con negrita y cursiva', () => {
    renderMarkdown('## 3. Datos (art. 14 ter d)\n\nTexto **fuerte** y *suave*.')
    expect(screen.getByRole('heading', { level: 2, name: /Datos/ })).toHaveAttribute('id', 'datos')
    expect(screen.getByText('fuerte').tagName).toBe('STRONG')
    expect(screen.getByText('suave').tagName).toBe('EM')
  })

  it('listas anidadas y numeradas', () => {
    renderMarkdown('- uno\n  - uno.a\n  - uno.b\n- dos\n\n1. primero\n2. segundo')
    const lists = screen.getAllByRole('list')
    expect(lists).toHaveLength(3)
    expect(within(lists[0]).getAllByRole('listitem')).toHaveLength(4)
    expect(lists[2].tagName).toBe('OL')
  })

  it('tablas: encabezados con scope, formato inline y región desplazable', () => {
    renderMarkdown('| Dato | Plazo |\n|---|---|\n| **Imágenes** | 30 días |')
    const region = screen.getByRole('region')
    expect(region).toHaveClass('overflow-x-auto')
    expect(region).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('columnheader', { name: 'Dato' })).toHaveAttribute('scope', 'col')
    expect(screen.getByRole('cell', { name: 'Imágenes' })).toBeInTheDocument()
    expect(screen.getByText('Imágenes').tagName).toBe('STRONG')
  })

  it('tabla sin encabezado: la primera columna nombra la fila (th scope=row) y no hay thead', () => {
    renderMarkdown('| | |\n|---|---|\n| **Responsable** | Comunidad |')
    expect(screen.queryByRole('columnheader')).not.toBeInTheDocument()
    expect(screen.getByRole('rowheader', { name: 'Responsable' })).toHaveAttribute('scope', 'row')
  })

  it('citas con su lista', () => {
    renderMarkdown('> **AVISO**\n>\n> Por seguridad:\n> - graba imágenes')
    const quote = screen.getByTestId('doc').querySelector('blockquote') as HTMLElement
    expect(within(quote).getByText('AVISO')).toBeInTheDocument()
    expect(within(quote).getByRole('listitem')).toHaveTextContent('graba imágenes')
  })

  it('las casillas "- [ ]" son solo un dibujo: sin input ni foco', () => {
    renderMarkdown('- [ ] **Soy mayor de 18 años**\n- [ ] He leído')
    const doc = screen.getByTestId('doc')
    expect(doc.querySelector('input')).toBeNull()
    expect(screen.getAllByRole('img', { name: 'Casilla sin marcar' })).toHaveLength(2)
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('☐')
  })

  it('en modo embebido los títulos bajan un nivel (el diálogo ya tiene su h2)', () => {
    renderMarkdown('## Sección\n\n### Parte', { embedded: true })
    expect(screen.getByRole('heading', { level: 3, name: 'Sección' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 4, name: 'Parte' })).toBeInTheDocument()
  })
})

describe('LegalBlocks: marcadores', () => {
  it('un dato configurado se pinta como texto', () => {
    renderMarkdown('RUT [[COMUNIDAD_RUT]].', { parties: { COMUNIDAD_RUT: '65.000.000-0' } })
    expect(screen.getByText('65.000.000-0')).toBeInTheDocument()
    expect(screen.queryByText(/Por completar/)).not.toBeInTheDocument()
  })

  it('un dato que falta se pinta como "Por completar: <etiqueta>", visible y marcado', () => {
    renderMarkdown('Representante: [[ADMINISTRADOR_NOMBRE]] y [[OPERADOR_RUT]].')
    const chips = screen.getAllByText(/Por completar:/)
    expect(chips).toHaveLength(2)
    expect(chips[0]).toHaveTextContent('Por completar: Nombre del administrador')
    expect(chips[0]).toHaveAttribute('data-legal-pending', 'ADMINISTRADOR_NOMBRE')
    expect(chips[1]).toHaveTextContent('Por completar: RUT del operador')
  })

  it('un valor heredado de Object ([[constructor]]) no cuenta como dato configurado', () => {
    renderMarkdown('[[CONSTRUCTOR]] y [[TOSTRING]]')
    expect(screen.getAllByText(/Por completar:/)).toHaveLength(2)
  })

  it('los datos de contrato se pintan "Según el contrato firmado", nunca "Por completar", aunque vengan en parties', () => {
    renderMarkdown('Precio [[PRECIO]], DPA [[ESTADO_DPA_NETCUP]]', { parties: { PRECIO: 'UF 1', ESTADO_DPA_NETCUP: 'firmado' } })
    expect(screen.getAllByText('Según el contrato firmado')).toHaveLength(2)
    expect(screen.queryByText('UF 1')).not.toBeInTheDocument()
    expect(screen.queryByText(/Por completar/)).not.toBeInTheDocument()
    expect(screen.getByTestId('doc').querySelector('[data-legal-contract="PRECIO"]')).not.toBeNull()
  })

  it('un correo con parámetros de mailto no se enlaza: se pinta como texto', () => {
    for (const value of ['x@y.cl?bcc=a@b.cl', 'x@y.cl&cc=z@y.cl', 'x@y.cl#a', 'x y@z.cl', 'a@b.cl,c@d.cl', 'x@y%0A.cl']) {
      const { unmount } = renderMarkdown('Escribe a [[CORREO_PRIVACIDAD]].', { parties: { CORREO_PRIVACIDAD: value } })
      expect(screen.queryByRole('link'), value).not.toBeInTheDocument()
      expect(screen.getByText(value)).toBeInTheDocument()
      unmount()
    }
  })

  it('el correo configurado es un enlace mailto; embebido es solo texto', () => {
    const parties = { CORREO_PRIVACIDAD: 'privacidad@aromos.cl' }
    const { unmount } = renderMarkdown('Escribe a [[CORREO_PRIVACIDAD]].', { parties })
    expect(screen.getByRole('link', { name: 'privacidad@aromos.cl' })).toHaveAttribute('href', 'mailto:privacidad@aromos.cl')
    unmount()

    renderMarkdown('Escribe a [[CORREO_PRIVACIDAD]].', { parties, embedded: true })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('privacidad@aromos.cl')).toBeInTheDocument()
  })
})

describe('LegalBlocks: enlaces', () => {
  it('un enlace a otro documento va a su ruta de la aplicación (con ancla)', () => {
    renderMarkdown('Ver [el contrato](04-contrato-de-encargo-de-tratamiento.md#seguridad).')
    expect(screen.getByRole('link', { name: 'el contrato' })).toHaveAttribute('href', '/legal/contrato-de-encargo#seguridad')
  })

  it('el nombre de un documento entre comillas invertidas se enlaza con su título', () => {
    renderMarkdown('Anexo (`04-contrato-de-encargo-de-tratamiento.md`) y `09-no-publicado.md`.')
    expect(screen.getByRole('link', { name: 'Contrato de encargo de tratamiento' })).toHaveAttribute('href', '/legal/contrato-de-encargo')
    // Un documento que no se publica queda como código, sin enlace roto.
    expect(screen.getByText('09-no-publicado.md').tagName).toBe('CODE')
  })

  it('http(s) abre en pestaña nueva con noopener noreferrer', () => {
    renderMarkdown('[Agencia](https://www.example.cl/agencia)')
    const link = screen.getByRole('link', { name: /Agencia/ })
    expect(link).toHaveAttribute('href', 'https://www.example.cl/agencia')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('cualquier otro destino se pinta como texto, sin enlace', () => {
    renderMarkdown('[a](javascript:void0) [b](data:text/html;base64,AAAA) [c](ftp://x.cl) [d](99-desconocido.md) [e](//evil.cl)')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByTestId('doc')).toHaveTextContent('a b c d e')
  })

  it('embebido ningún enlace saca de la pantalla', () => {
    renderMarkdown('[contrato](04-contrato-de-encargo-de-tratamiento.md) [web](https://x.cl) `04-contrato-de-encargo-de-tratamiento.md`', {
      embedded: true,
    })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('classifyLegalHref', () => {
    const resolve = (file: string) => (file === '01-politica.md' ? '/privacy-policy' : undefined)
    expect(classifyLegalHref('01-politica.md', resolve)).toEqual({ kind: 'document', route: '/privacy-policy' })
    expect(classifyLegalHref('01-politica.md#a', resolve)).toEqual({ kind: 'document', route: '/privacy-policy#a' })
    expect(classifyLegalHref('02-x.md', resolve)).toEqual({ kind: 'none' })
    expect(classifyLegalHref('#seccion', resolve)).toEqual({ kind: 'anchor', href: '#seccion' })
    expect(classifyLegalHref('https://a.cl', resolve)).toEqual({ kind: 'external', href: 'https://a.cl' })
    expect(classifyLegalHref('mailto:a@b.cl', resolve)).toEqual({ kind: 'none' })
  })
})

describe('LegalBlocks: seguridad', () => {
  it('un texto con HTML se pinta como texto: no crea elementos ni ejecuta nada', () => {
    const source = [
      '<script>window.__pwned = true</script>',
      '',
      'Hola <img src=x onerror="window.__pwned = true"> <b>negrita</b> &amp; <a href="https://evil.cl">enlace</a>',
      '',
      '| <i>col</i> |',
      '|---|',
      '| <iframe src="https://evil.cl"></iframe> |',
    ].join('\n')
    renderMarkdown(source)

    const doc = screen.getByTestId('doc')
    expect(doc.querySelector('script, img, iframe, b, i, a')).toBeNull()
    expect(doc).toHaveTextContent('<script>window.__pwned = true</script>')
    expect(doc).toHaveTextContent('<img src=x onerror="window.__pwned = true">')
    expect(doc).toHaveTextContent('&amp;')
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
  })
})
