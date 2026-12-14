import { PRIVACY_POLICY_EFFECTIVE_DATE, PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { LEGAL_DOCUMENT_ROUTES, TERMS_VERSION, type LegalDocumentSlug } from './legalVersions'
import { applyLegalTokens } from './legalTokens'
import { parseLegalMarkdown } from './markdown/parser'
import type { ParsedLegalDocument } from './markdown/types'
import privacyRaw from './documents/01-politica-de-privacidad.md?raw'
import termsRaw from './documents/02-terminos-y-condiciones-de-uso.md?raw'
import servicesRaw from './documents/03-condiciones-del-servicio-para-condominios.md?raw'
import processorRaw from './documents/04-contrato-de-encargo-de-tratamiento.md?raw'
import biometricRaw from './documents/05-autorizacion-tratamiento-biometrico.md?raw'
import noticesRaw from './documents/06-avisos-y-carteles.md?raw'
import confidentialityRaw from './documents/07-compromiso-de-confidencialidad-del-personal.md?raw'

export { TERMS_VERSION } from './legalVersions'

export type { LegalDocumentSlug } from './legalVersions'

export interface LegalDocumentDefinition {
  slug: LegalDocumentSlug
  /** Nombre del archivo en `documents/`; los textos se enlazan entre sí por él. */
  fileName: string
  route: string
  /** Título corto (tarjetas, pestaña del navegador). El H1 del texto es el título de la página. */
  title: string
  description: string
  audience: string
  /** Debe coincidir con el encabezado "Versión X" del `.md` (un test lo verifica). */
  version: string
  /** `true`: se lista en el índice `/legal` para cualquier persona. Los demás se leen por su dirección. */
  public: boolean
  /** Fecha de vigencia por defecto del marcador `[[FECHA_VIGENCIA]]` (los contratos la fijan por acuerdo). */
  effectiveFrom?: { iso: string; label: string }
  /** Anclas antiguas → ancla actual, para que los enlaces y QR ya impresos sigan funcionando. */
  anchorAliases?: Readonly<Record<string, string>>
  raw: string
}

const PACKAGE_EFFECTIVE_DATE = { iso: PRIVACY_POLICY_EFFECTIVE_DATE, label: PRIVACY_POLICY_EFFECTIVE_DATE_LABEL }

export const LEGAL_DOCUMENTS: readonly LegalDocumentDefinition[] = [
  {
    slug: 'privacidad',
    fileName: '01-politica-de-privacidad.md',
    route: LEGAL_DOCUMENT_ROUTES.privacidad,
    title: 'Política de privacidad',
    description: 'Cómo se tratan tus datos en el control de acceso: qué se guarda, por cuánto tiempo y cómo ejercer tus derechos.',
    audience: 'Residentes, visitas y cualquier persona que pase por el acceso',
    version: PRIVACY_POLICY_VERSION,
    public: true,
    effectiveFrom: PACKAGE_EFFECTIVE_DATE,
    // Anclas de la política hasta la versión 5.0.
    anchorAliases: {
      responsable: 'quien-es-el-responsable-y-como-contactarlo',
      datos: 'que-datos-tratamos',
      finalidades: 'para-que-usamos-los-datos-y-con-que-base-legal',
      encargados: 'destinatarios-y-encargados',
      transferencias: 'transferencias-internacionales',
      conservacion: 'cuanto-tiempo-conservamos-los-datos',
      seguridad: 'como-protegemos-los-datos',
      derechos: 'tus-derechos-y-como-ejercerlos',
      reclamo: 'reclamo-ante-la-agencia',
      fuentes: 'de-donde-obtenemos-los-datos',
      decisiones: 'decisiones-automatizadas',
      biometria: 'reconocimiento-facial-solo-con-tu-autorizacion',
      version: 'cambios-a-esta-politica',
    },
    raw: privacyRaw,
  },
  {
    slug: 'terminos',
    fileName: '02-terminos-y-condiciones-de-uso.md',
    route: LEGAL_DOCUMENT_ROUTES.terminos,
    title: 'Términos y condiciones de uso',
    description: 'Las reglas para usar la aplicación: tu cuenta, el uso permitido, las visitas y la responsabilidad.',
    audience: 'Residentes, administración y personal que usan la aplicación',
    version: TERMS_VERSION,
    public: true,
    effectiveFrom: PACKAGE_EFFECTIVE_DATE,
    raw: termsRaw,
  },
  {
    slug: 'autorizacion-biometrica',
    fileName: '05-autorizacion-tratamiento-biometrico.md',
    route: LEGAL_DOCUMENT_ROUTES['autorizacion-biometrica'],
    title: 'Autorización del rostro',
    description: 'El texto que aceptas, aparte y de forma opcional, antes de registrar tu rostro.',
    audience: 'Residentes mayores de 18 años que quieran registrar su rostro',
    version: '2.0',
    public: true,
    effectiveFrom: PACKAGE_EFFECTIVE_DATE,
    raw: biometricRaw,
  },
  {
    slug: 'avisos',
    fileName: '06-avisos-y-carteles.md',
    route: LEGAL_DOCUMENT_ROUTES['avisos'],
    title: 'Avisos y carteles',
    description: 'Los carteles del acceso, el aviso del kiosko y los pies de los correos, listos para imprimir.',
    audience: 'Administración y conserjería del condominio',
    version: '1.0',
    public: true,
    effectiveFrom: PACKAGE_EFFECTIVE_DATE,
    raw: noticesRaw,
  },
  {
    slug: 'condominios',
    fileName: '03-condiciones-del-servicio-para-condominios.md',
    route: LEGAL_DOCUMENT_ROUTES['condominios'],
    title: 'Condiciones del servicio para condominios',
    description: 'El contrato entre la comunidad y el operador de Vigilia.',
    audience: 'Comunidad de copropietarios y operador de la plataforma',
    version: '1.0',
    public: false,
    raw: servicesRaw,
  },
  {
    slug: 'contrato-de-encargo',
    fileName: '04-contrato-de-encargo-de-tratamiento.md',
    route: LEGAL_DOCUMENT_ROUTES['contrato-de-encargo'],
    title: 'Contrato de encargo de tratamiento',
    description: 'Cómo el operador trata datos personales por cuenta de la comunidad (anexo de las condiciones del servicio).',
    audience: 'Comunidad de copropietarios y operador de la plataforma',
    version: '1.0',
    public: false,
    raw: processorRaw,
  },
  {
    slug: 'confidencialidad',
    fileName: '07-compromiso-de-confidencialidad-del-personal.md',
    route: LEGAL_DOCUMENT_ROUTES['confidencialidad'],
    title: 'Compromiso de confidencialidad del personal',
    description: 'El compromiso que firma el personal que usa Vigilia: confidencialidad y uso correcto.',
    audience: 'Administración, conserjería y guardias',
    version: '1.0',
    public: false,
    raw: confidentialityRaw,
  },
]

export function getLegalDocument(slug: LegalDocumentSlug): LegalDocumentDefinition {
  const document = LEGAL_DOCUMENTS.find((candidate) => candidate.slug === slug)
  if (!document) {
    throw new Error(`Documento legal desconocido: ${slug}`)
  }
  return document
}

export function findLegalDocumentByFileName(fileName: string): LegalDocumentDefinition | undefined {
  return LEGAL_DOCUMENTS.find((document) => document.fileName === fileName)
}

const parsedCache = new Map<LegalDocumentSlug, ParsedLegalDocument>()

/** Texto ya procesado (números del backend aplicados, notas internas fuera). Se calcula una vez por documento. */
export function getParsedLegalDocument(slug: LegalDocumentSlug): ParsedLegalDocument {
  const cached = parsedCache.get(slug)
  if (cached) {
    return cached
  }
  const parsed = parseLegalMarkdown(applyLegalTokens(getLegalDocument(slug).raw))
  parsedCache.set(slug, parsed)
  return parsed
}

/** Versión que declara el encabezado del `.md` ("**Versión 6.0 …**"), o `null`. */
export function readMarkdownVersion(raw: string): string | null {
  return /^\*\*Versión\s+(\d+(?:\.\d+)*)/m.exec(raw)?.[1] ?? null
}
