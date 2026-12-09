import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import indexHtml from '../index.html?raw'
import kioskManifestRaw from '../public/kiosk.webmanifest?raw'
import manifestRaw from '../public/manifest.webmanifest?raw'
import nginxConf from '../nginx.conf?raw'
import swSource from '../public/sw.js?raw'

interface ManifestIcon {
  src: string
  sizes: string
  type: string
  purpose?: string
}

interface Manifest {
  id: string
  name: string
  short_name: string
  lang: string
  start_url: string
  scope: string
  display: string
  background_color: string
  theme_color: string
  icons: ManifestIcon[]
}

const manifest = JSON.parse(manifestRaw) as Manifest
const kioskManifest = JSON.parse(kioskManifestRaw) as Manifest

function publicFile(path: string): Buffer {
  return readFileSync(join(process.cwd(), 'public', path))
}

/** Ancho y alto declarados en la cabecera IHDR de un PNG. */
function pngSize(bytes: Buffer): { width: number; height: number } {
  const signature = bytes.subarray(0, 8).toString('hex')
  expect(signature).toBe('89504e470d0a1a0a')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe('manifest.webmanifest (app instalable)', () => {
  it('es una app independiente, en español, a pantalla propia y con el alcance de todo el sitio', () => {
    expect(manifest).toMatchObject({
      id: '/',
      name: 'Vigilia',
      short_name: 'Vigilia',
      lang: 'es-CL',
      start_url: '/',
      scope: '/',
      display: 'standalone',
    })
    expect(manifest.background_color).toMatch(/^#[0-9A-Fa-f]{6}$/)
    expect(manifest.theme_color).toMatch(/^#[0-9A-Fa-f]{6}$/)
  })

  it('declara iconos de 192 y 512, normales y maskable, y todos existen con el tamaño declarado', () => {
    const keys = manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`).sort()
    expect(keys).toEqual(['192x192:any', '192x192:maskable', '512x512:any', '512x512:maskable'])

    for (const icon of manifest.icons) {
      expect(icon.type).toBe('image/png')
      const { width, height } = pngSize(publicFile(icon.src))
      expect(`${width}x${height}`).toBe(icon.sizes)
    }
  })

  it('los iconos "maskable" no vienen juntos con "any" (cada uno con un solo propósito)', () => {
    manifest.icons.forEach((icon) => expect(['any', 'maskable']).toContain(icon.purpose))
  })

  it('el kiosko conserva su propio manifest y su alcance, dentro del de la app', () => {
    expect(kioskManifest.scope).toBe('/digital-concierge')
    expect(kioskManifest.start_url).toBe('/digital-concierge')
    expect(kioskManifest.display).toBe('fullscreen')
    expect(kioskManifest.scope.startsWith(manifest.scope)).toBe(true)
    expect(manifest.start_url).not.toBe(kioskManifest.start_url)
  })
})

describe('iconos y favicon', () => {
  it('existen el icono de iOS (180), la insignia (96) y el favicon con 16/32/48', () => {
    expect(pngSize(publicFile('/icons/apple-touch-icon.png'))).toEqual({ width: 180, height: 180 })
    expect(pngSize(publicFile('/icons/badge-96.png'))).toEqual({ width: 96, height: 96 })
    expect(pngSize(publicFile('/icons/favicon-64.png'))).toEqual({ width: 64, height: 64 })

    const ico = publicFile('/favicon.ico')
    // Cabecera ICO: reservado 0, tipo 1 (icono) y la cantidad de imágenes.
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1])
    const count = ico.readUInt16LE(4)
    const sizes = Array.from({ length: count }, (_, index) => ico.readUInt8(6 + index * 16) || 256).sort((a, b) => a - b)
    expect(sizes).toEqual([16, 32, 48])
  })

  it('el icono de iOS no tiene canal alfa (iOS pinta de negro lo transparente)', () => {
    // Tipo de color del PNG (byte 25 de la cabecera IHDR): 2 = RGB sin transparencia.
    expect(publicFile('/icons/apple-touch-icon.png').readUInt8(25)).toBe(2)
  })

  it('no se tocaron los iconos que usa el kiosko', () => {
    expect(pngSize(publicFile('/icons/icon-192.png'))).toEqual({ width: 192, height: 192 })
    expect(pngSize(publicFile('/icons/icon-512.png'))).toEqual({ width: 512, height: 512 })
  })
})

describe('index.html', () => {
  it('enlaza el manifest, el favicon real y los metadatos de iOS', () => {
    expect(indexHtml).toContain('<link rel="manifest" href="/manifest.webmanifest" />')
    expect(indexHtml).toContain('href="/favicon.ico"')
    expect(indexHtml).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />')
    expect(indexHtml).toContain('<meta name="apple-mobile-web-app-title" content="Vigilia" />')
    expect(indexHtml).toContain('<meta name="theme-color"')
  })

  it('tiene un solo enlace a manifest (el kiosko lo cambia mientras está montado)', () => {
    expect(indexHtml.match(/rel="manifest"/g)).toHaveLength(1)
  })
})

describe('nginx.conf', () => {
  function block(selector: string): string {
    const start = nginxConf.indexOf(selector)
    expect(start).toBeGreaterThan(-1)
    return nginxConf.slice(start, nginxConf.indexOf('\n    }', start))
  }

  it('sw.js nunca se guarda en caché y se sirve como JavaScript', () => {
    const sw = block('location = /sw.js {')
    expect(sw).toContain('default_type application/javascript;')
    expect(sw).toContain('add_header Cache-Control "no-cache" always;')
    expect(sw).not.toMatch(/immutable|max-age/)
  })

  it('el manifest se sirve como application/manifest+json y sin caché', () => {
    const webmanifest = block('location ~* \\.webmanifest$ {')
    expect(webmanifest).toContain('default_type application/manifest+json;')
    expect(webmanifest).toContain('add_header Cache-Control "no-cache" always;')
  })

  it('conserva las reglas de version.json, assets con hash y el service worker del kiosko', () => {
    expect(block('location = /version.json {')).toContain('no-store')
    expect(block('location ^~ /assets/ {')).toContain('immutable')
    expect(block('location = /kiosk-sw.js {')).toContain('"no-cache"')
  })

  it('el sw.js del servidor no pasa por la regla de iconos y estáticos (que sí guarda en caché)', () => {
    // La regla de estáticos termina en png|jpg|svg|ico|webp|woff: sw.js no calza, y además hay una exacta antes.
    expect(/\.(png|jpe?g|svg|ico|webp|woff2?)$/.test('/sw.js')).toBe(false)
  })
})

describe('sw.js (archivo publicado)', () => {
  it('es un archivo de la raíz, sin hash en el nombre, con versión visible y sin caché propia', () => {
    expect(swSource).toMatch(/const SW_VERSION = '\d+\.\d+\.\d+'/)
    expect(swSource).not.toMatch(/addEventListener\('fetch'/)
    expect(swSource).not.toMatch(/caches\.|importScripts|XMLHttpRequest|fetch\(/)
  })

  it('usa los iconos que existen', () => {
    for (const path of [...swSource.matchAll(/'(\/icons\/[a-z0-9-]+\.png)'/g)].map((match) => match[1])) {
      expect(() => publicFile(path)).not.toThrow()
    }
  })
})
