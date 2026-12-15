import { describe, expect, it } from 'vitest'
import indexHtml from '../../index.html?raw'
import indexCss from '../index.css?raw'
import privacyMarkdown from '../legal/documents/01-politica-de-privacidad.md?raw'
import {
  THIRD_PARTY_FONT_PROVIDERS,
  DEFAULT_PRIVACY_CONTROLLER_NAME,
  RETENTION_DAYS,
  getConfiguredPrivacyController,
  getPrivacyController,
  getPrivacyPolicyDisplayUrl,
  getPrivacyPolicyUrl,
} from './privacyPolicy'

describe('getPrivacyController', () => {
  it('lee el responsable y el correo de las variables de entorno', () => {
    expect(
      getPrivacyController({
        VITE_PRIVACY_CONTROLLER_NAME: '  Comunidad San Lorenzo ',
        VITE_PRIVACY_CONTACT_EMAIL: ' privacidad@sanlorenzo.cl ',
      }),
    ).toEqual({ name: 'Comunidad San Lorenzo', contactEmail: 'privacidad@sanlorenzo.cl' })
  })

  it('sin variables usa el respaldo y deja el correo en null', () => {
    expect(getPrivacyController({})).toEqual({ name: DEFAULT_PRIVACY_CONTROLLER_NAME, contactEmail: null })
    expect(getPrivacyController({ VITE_PRIVACY_CONTROLLER_NAME: '   ', VITE_PRIVACY_CONTACT_EMAIL: '' })).toEqual({
      name: DEFAULT_PRIVACY_CONTROLLER_NAME,
      contactEmail: null,
    })
  })

  it('un correo con parámetros de mailto, varios destinatarios o caracteres de control es inválido', () => {
    for (const email of ['x@y.cl?bcc=a@b.cl', 'x@y.cl&cc=a@b.cl', 'x@y.cl#frag', 'x@y.cl/ruta', 'a@b.cl,c@d.cl', 'a@b.cl;c@d.cl', 'x@y%0A.cl', '<x@y.cl>']) {
      expect(getPrivacyController({ VITE_PRIVACY_CONTACT_EMAIL: email }).contactEmail, email).toBeNull()
    }
    expect(getPrivacyController({ VITE_PRIVACY_CONTACT_EMAIL: 'privacidad+ley@sub.dominio.cl' }).contactEmail).toBe('privacidad+ley@sub.dominio.cl')
  })

  it('un correo inválido o un valor que no es texto cuenta como faltante', () => {
    expect(getPrivacyController({ VITE_PRIVACY_CONTACT_EMAIL: 'admin' }).contactEmail).toBeNull()
    expect(getPrivacyController({ VITE_PRIVACY_CONTACT_EMAIL: 'a b@c.cl' }).contactEmail).toBeNull()
    expect(getPrivacyController({ VITE_PRIVACY_CONTACT_EMAIL: 42 }).contactEmail).toBeNull()
  })
})

describe('plazos de conservación (fuente única)', () => {
  it('coinciden con los valores por defecto del backend (P7.R)', () => {
    expect(RETENTION_DAYS).toMatchObject({
      images: 30,
      visits: 90,
      conciergeSessions: 90,
      accessLogs: 90,
      anomalies: 90,
      notifications: 90,
      audit: 365,
      systemLogs: 30,
      disabledUsers: 30,
      faceInactive: 365,
      faceConsentEvidence: 365,
    })
  })

  it('incluye los plazos de las solicitudes de hogar que el texto legal cita (90 cerradas / 30 aprobadas)', () => {
    expect(RETENTION_DAYS.invitationsClosed).toBe(90)
    expect(RETENTION_DAYS.invitationsApproved).toBe(30)
  })

  it('la política legal toma sus plazos de aquí: cada clave configurable aparece como {{retention.*}} en el texto', () => {
    // El plazo de las tomas de rostro y el de hogar son los que más se desalinean: se exige que el .md los referencie.
    for (const key of Object.keys(RETENTION_DAYS)) {
      expect(privacyMarkdown, `{{retention.${key}}} no aparece en 01-politica-de-privacidad.md`).toContain(`{{retention.${key}}}`)
    }
  })
})

describe('terceros que reciben la IP al cargar la app (fuentes)', () => {
  /** Hosts externos que el frontend carga de verdad: <link>/<script> del HTML y @import/url() del CSS. */
  function loadedExternalHosts(): string[] {
    const urls = [
      ...Array.from(indexHtml.matchAll(/(?:href|src)="(https?:\/\/[^"]+)"/g), (match) => match[1]),
      ...Array.from(indexCss.matchAll(/url\(\s*["']?(https?:\/\/[^"')\s]+)/g), (match) => match[1]),
    ]
    return [...new Set(urls.map((url) => new URL(url).host))]
  }

  it('todo host externo que carga el frontend está declarado en la política', () => {
    const declared = new Set(THIRD_PARTY_FONT_PROVIDERS.flatMap((provider) => provider.hosts))
    const loaded = loadedExternalHosts()

    // Hoy: Inter desde rsms.me (index.html) y Outfit/Geist Mono desde Google Fonts (index.css).
    expect(loaded).toEqual(expect.arrayContaining(['rsms.me', 'fonts.googleapis.com']))
    for (const host of loaded) {
      expect(declared.has(host), `${host} no está declarado en THIRD_PARTY_FONT_PROVIDERS`).toBe(true)
    }
  })

  it('la política legal nombra a cada proveedor de fuentes (el texto debe declarar lo que el sitio carga)', () => {
    for (const provider of THIRD_PARTY_FONT_PROVIDERS) {
      expect(privacyMarkdown, `${provider.name} no se menciona en 01-politica-de-privacidad.md`).toContain(provider.name)
    }
  })
})

describe('getConfiguredPrivacyController', () => {
  it('devuelve null en lo que no está configurado, sin los respaldos de getPrivacyController', () => {
    expect(getConfiguredPrivacyController({})).toEqual({ name: null, contactEmail: null })
    expect(getConfiguredPrivacyController({ VITE_PRIVACY_CONTROLLER_NAME: 'Comunidad X', VITE_PRIVACY_CONTACT_EMAIL: 'a@b.cl' })).toEqual({
      name: 'Comunidad X',
      contactEmail: 'a@b.cl',
    })
  })
})

describe('URLs', () => {
  it('arma la URL absoluta (QR) y la corta legible de la política', () => {
    expect(getPrivacyPolicyUrl('https://vigilia.example.cl')).toBe('https://vigilia.example.cl/privacy-policy')
    expect(getPrivacyPolicyDisplayUrl('https://vigilia.example.cl')).toBe('vigilia.example.cl/privacy-policy')
  })
})
