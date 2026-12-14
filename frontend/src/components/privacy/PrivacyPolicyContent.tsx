import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import {
  AI_PROVIDER_ABUSE_LOG_DAYS,
  DATA_EXPORT_CONTENTS,
  DATA_EXPORT_EXCLUDED,
  THIRD_PARTY_FONT_PROVIDERS,
  PRIVACY_POLICY_EFFECTIVE_DATE,
  PRIVACY_POLICY_EFFECTIVE_DATE_LABEL,
  PRIVACY_POLICY_VERSION,
  PROFILE_PRIVACY_PATH,
  RETENTION_DAYS,
  RETENTION_RULES,
  RIGHTS_RESPONSE_DAYS,
  MISSING_PRIVACY_CONTACT_TEXT,
  describeRetentionPeriod,
  getPrivacyController,
  getPrivacySection,
  type PrivacyController,
  type PrivacySectionId,
} from '@/helpers/privacyPolicy'

interface PrivacyPolicyContentProps {
  /**
   * Dentro del kiosko (dispositivo público): sin enlaces que saquen al
   * visitante de la pantalla (`mailto:`, "Mi perfil") y con encabezados h3,
   * porque el título del diálogo ya es el h2.
   */
  embedded?: boolean
}

type HeadingTag = 'h2' | 'h3'

interface PolicySectionProps {
  id: PrivacySectionId
  headingTag: HeadingTag
  children: ReactNode
}

function PolicySection({ id, headingTag: Heading, children }: PolicySectionProps) {
  const { number, title } = getPrivacySection(id)
  const headingId = `${id}-titulo`

  return (
    <section id={id} aria-labelledby={headingId} className="scroll-mt-6">
      <Heading
        id={headingId}
        // Recibe el foco al elegir la sección en el índice del celular; no es interactivo, así que sin contorno.
        tabIndex={-1}
        className={clsx(
          'outline-none',
          'flex items-baseline gap-3 font-semibold tracking-tight text-balance text-fg',
          // h3 = dentro del diálogo del kiosko, bajo su título.
          Heading === 'h3' ? 'text-base/7' : 'text-xl/8 md:text-[22px]/8',
        )}
      >
        <span aria-hidden="true" className="font-mono text-sm font-semibold text-accent tabular-nums">
          {number}
        </span>
        {title}
      </Heading>
      {/* Los párrafos y listas quedan en ~70 caracteres por línea; tablas y tarjetas usan todo el ancho de la columna. */}
      <div
        className={clsx(
          'mt-4 space-y-4 text-base/7 text-fg',
          '[&>p]:max-w-[70ch] [&>p]:text-pretty',
        )}
      >
        {children}
      </div>
    </section>
  )
}

function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-fg">{children}</strong>
}

function BulletList({ items }: { items: readonly string[] }) {
  return (
    <ul role="list" className="max-w-[70ch] space-y-2">
      {items.map((item) => (
        <li key={item} className="relative pl-5">
          <span aria-hidden="true" className="absolute top-[0.7rem] left-0 size-1.5 rounded-full bg-accent/60" />
          {item}
        </li>
      ))}
    </ul>
  )
}

function ContactValue({ controller, embedded }: { controller: PrivacyController; embedded: boolean }) {
  if (controller.contactEmail === null) {
    return <span>{MISSING_PRIVACY_CONTACT_TEXT}</span>
  }
  if (embedded) {
    return <span className="font-medium break-all text-fg">{controller.contactEmail}</span>
  }
  return (
    <a
      href={`mailto:${controller.contactEmail}`}
      className="font-medium break-all text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent"
    >
      {controller.contactEmail}
    </a>
  )
}

// --- Contenido estático ---

const DATA_CATEGORIES: readonly { title: string; detail: string }[] = [
  { title: 'Identificación', detail: 'Nombre y RUT de residentes y visitantes.' },
  { title: 'Contacto', detail: 'Teléfono y correo electrónico.' },
  { title: 'Residencia', detail: 'Unidad, grupo familiar y vehículos (patente, marca, modelo y color).' },
  {
    title: 'Imagen',
    detail:
      'Video de las cámaras del acceso y los espacios comunes, fotos de las alertas de seguridad, recortes y fotos completas de las patentes, la foto de quien cruza una puerta con registro de personas (y, si se activa, el recorte de su rostro) y, si la subes, tu foto de perfil.',
  },
  {
    title: 'Rostro',
    detail:
      'Si lo autorizas: por cada toma que registras, un código numérico de tu rostro y un recorte pequeño, y el registro de tu autorización (fecha, versión del texto, dirección IP y navegador). Donde el condominio activa la comparación: el resultado de comparar el rostro de quien cruza (a quién identificó, o que no hubo identificación, y un número de parecido); de quien no registró su rostro no se guarda el código.',
  },
  {
    title: 'Voz y transcripción',
    detail: 'Lo que dices al hablar con la asistente en el citófono o el kiosko, procesado en tiempo real.',
  },
  {
    title: 'Registros de acceso',
    detail: 'Ingresos, patentes detectadas, visitas, aprobaciones y notificaciones, con su fecha y hora.',
  },
  {
    title: 'Datos técnicos de seguridad',
    detail: 'Dirección IP y navegador de quien usa la aplicación, en el registro de auditoría.',
  },
]

const PURPOSES: readonly { purpose: string; basis: string }[] = [
  {
    purpose: 'Administrar residentes, familias, unidades y vehículos',
    basis: 'Ejecución del contrato de administración del condominio (art. 13 c).',
  },
  {
    purpose: 'Abrir el acceso a los vehículos de residentes por su patente',
    basis: 'Ejecución del contrato e interés legítimo en la seguridad (art. 13 c y d).',
  },
  {
    purpose: 'Leer la patente de los vehículos de visitantes',
    basis: 'Interés legítimo en el control de acceso, con aviso visible en el acceso (art. 13 d).',
  },
  {
    purpose: 'Atender a visitantes con la asistente de voz y registrar la visita',
    basis:
      'Interés legítimo en operar el control de acceso, con aviso antes de la conversación (art. 13 d). La voz no se graba para otros fines.',
  },
  {
    purpose: 'Videovigilancia de espacios comunes y detección de situaciones de riesgo',
    basis: 'Interés legítimo en la seguridad del condominio, con una ponderación documentada (art. 13 d).',
  },
  {
    purpose: 'Registrar cuántas personas entran y salen por una puerta (registro de personas, solo si la administración lo activa en la cámara)',
    basis:
      'Interés legítimo en la seguridad y el control de acceso, con aviso visible. Se guarda una foto, la dirección y la hora de cada paso (art. 13 d).',
  },
  {
    purpose: 'Registrar tu rostro para que el sistema pueda reconocerte como residente en el acceso (opcional, solo para mayores de 18 años)',
    basis:
      'Tu consentimiento expreso, que la ley exige para datos sensibles como los biométricos, y que puedes revocar cuando quieras desde Mi perfil, en Reconocimiento en el acceso.',
  },
  {
    purpose:
      'Comparar el rostro de quien cruza una puerta con los rostros registrados, en modo de prueba y solo si la administración lo activa en la cámara',
    basis:
      'Para quien registró su rostro, su consentimiento expreso. Al resto de las personas que cruzan se les procesa el rostro solo de forma transitoria y sin guardarlo (ver la sección 12). La comparación no abre nada ni produce efectos sobre nadie.',
  },
  {
    purpose: 'Avisar al residente que llegó una visita (aplicación o correo)',
    basis: 'Ejecución del contrato: es parte del servicio (art. 13 c).',
  },
  {
    purpose: 'Registro de auditoría y seguridad del sistema',
    basis: 'Interés legítimo en la seguridad y la trazabilidad del sistema (art. 13 d).',
  },
]

interface Processor {
  name: string
  location: string
  service: string
  data: string
  note?: string
}

const PROCESSORS: readonly Processor[] = [
  {
    name: 'OpenAI',
    location: 'Estados Unidos',
    service:
      'Procesa en tiempo real la voz de la conversación con la asistente y su transcripción, analiza imágenes de las cámaras para detectar anomalías y opera el agente de texto del sistema.',
    data: 'Voz, transcripción, datos que entrega el visitante e imágenes de las cámaras.',
    note: `Conserva sus registros de monitoreo de abuso hasta ${AI_PROVIDER_ABUSE_LOG_DAYS} días. Su servicio de voz en tiempo real no admite retención cero.`,
  },
  {
    name: 'Proveedor de correo (SMTP)',
    location: 'Según el proveedor contratado',
    service: 'Envía correos del sistema, como los avisos a residentes y la recuperación de contraseña.',
    data: 'Correo electrónico, nombre y datos de la visita.',
    note: 'El envío del código QR al visitante por SMS no está activo.',
  },
  {
    name: 'Cloudflare',
    location: 'Servicio en la nube, puede estar fuera de Chile',
    service:
      'Guarda las imágenes del sistema en un almacenamiento privado: las fotos de las alertas de seguridad, las de las personas que cruzan una puerta con registro de personas, las de las patentes (recorte y foto completa), las fotos de perfil y, si lo autorizas, los recortes de tu rostro. No tienen enlaces públicos: solo se ven dentro de la aplicación, con tu sesión y según tu rol.',
    data: 'Fotos de alertas, de personas en la puerta, de patentes y de perfil, y recortes del rostro de quien lo autoriza.',
  },
  {
    name: 'Proveedor de hosting',
    location: 'Según el despliegue del condominio',
    service: 'Aloja el servidor, la base de datos y esta aplicación.',
    data: 'Los datos del sistema, con conexiones cifradas.',
  },
]

const SECURITY_MEASURES: readonly string[] = [
  'Control de acceso por rol y por condominio: cada persona ve y hace solo lo que su rol permite, y solo en su condominio.',
  'Cifrado de las credenciales de las cámaras guardadas en el sistema.',
  'Conexiones cifradas (HTTPS/TLS).',
  `Registro de auditoría de las acciones relevantes: guarda quién actuó, su dirección IP y su navegador durante ${RETENTION_DAYS.audit} días, con fines de seguridad; los demás datos personales de los cambios se ocultan.`,
  'Límite de intentos en el inicio de sesión y en los servicios públicos, para frenar abusos.',
  `Registros técnicos del servidor con teléfonos enmascarados y patentes parciales, sin nombres ni RUT, que se borran a los ${RETENTION_DAYS.systemLogs} días.`,
  'Borrado y anonimización automáticos según los plazos de esta política.',
]

const RIGHTS: readonly { name: string; detail: string }[] = [
  { name: 'Acceso', detail: 'Saber qué datos tuyos se tratan, para qué y con quién se comparten.' },
  { name: 'Rectificación', detail: 'Corregir datos inexactos, desactualizados o incompletos.' },
  {
    name: 'Supresión',
    detail: 'Pedir que se borren tus datos cuando ya no son necesarios o no hay una base legal para tratarlos.',
  },
  { name: 'Oposición', detail: 'Oponerte a un tratamiento basado en el interés legítimo, por motivos de tu situación.' },
  { name: 'Bloqueo', detail: 'Pedir que se suspenda el tratamiento mientras se resuelve una solicitud tuya.' },
  {
    name: 'Portabilidad',
    detail: 'Recibir tus datos en un formato estructurado y de uso común, para llevarlos a otro servicio.',
  },
]

const SOURCES: readonly string[] = [
  'Tú: al crear tu cuenta, registrar tus vehículos o hablar con la asistente en el acceso.',
  'El residente que registra tu visita: tu nombre, RUT, teléfono o patente.',
  'La administración del condominio, al dar de alta a residentes y unidades.',
  'Las cámaras y el lector de patentes del acceso.',
  'Tú, con la cámara de tu equipo, si autorizas el registro de tu rostro.',
]

const AUTOMATED_DECISIONS: readonly string[] = [
  'El lector de patentes abre el acceso de forma automática solo a vehículos registrados y autorizados.',
  'Si no reconoce un vehículo, no lo rechaza de forma definitiva: avisa a un residente o a la conserjería, que decide.',
  'La asistente de voz no aprueba ni niega visitas por su cuenta: avisa al residente, que es quien decide. Si no puede resolver, te deriva a una persona.',
  'La comparación de rostros, en las cámaras donde el condominio la activa, no produce efectos sobre ti: no abre puertas ni portones, no avisa a nadie y no decide nada. Su resultado solo lo ve la administración. Si algún día llegara a abrir accesos o a tener otro efecto, se publicará una versión nueva de esta política.',
  'Puedes pedir que una persona revise cualquier decisión, dar tu punto de vista y pedir una explicación.',
]

// TODO(policy): backup retention period pending
const BACKUP_COPIES_NOTE =
  'Las copias de respaldo de la base de datos pueden conservar esos códigos hasta que la copia caduque, aunque ya los hayas borrado.'

function RetentionBar({ days }: { days: number }) {
  const percent = Math.max(2, Math.min(100, (days / RETENTION_DAYS.audit) * 100))
  return (
    <span aria-hidden="true" className="mt-2 block h-1 w-20 overflow-hidden rounded-full bg-surface-2">
      <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
    </span>
  )
}

/**
 * Tabla de plazos. Desde `md` es la tabla de datos de siempre; en celular la reemplaza una lista de tarjetas con el
 * mismo contenido. Cada una se oculta con `display: none` en el ancho que no le toca, así que los lectores de pantalla
 * solo encuentran una de las dos.
 */
function RetentionTable() {
  return (
    <>
      <div className="hidden overflow-hidden rounded-xl bg-surface ring-1 ring-border md:block">
        <table className="w-full text-left text-sm/6">
          <caption className="sr-only">Plazos de conservación de los datos</caption>
          <thead className="bg-surface-2/60 text-xs font-medium tracking-wide text-fg-muted uppercase">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Dato
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Al vencer el plazo
              </th>
              <th scope="col" className="w-36 px-4 py-3 font-medium">
                Plazo
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {RETENTION_RULES.map((rule) => (
              <tr key={rule.key} className="align-top">
                <th scope="row" className="px-4 py-4 font-normal">
                  <span className="block font-semibold text-fg">{rule.data}</span>
                  <span className="mt-0.5 block text-fg-muted">{rule.detail}</span>
                </th>
                <td className="px-4 py-4 text-fg">{rule.action}</td>
                <td className="px-4 py-4">
                  <span className="block font-semibold whitespace-nowrap text-fg tabular-nums">{describeRetentionPeriod(rule)}</span>
                  <span className="block text-xs text-fg-muted">{rule.from}</span>
                  {rule.days !== null && <RetentionBar days={rule.days} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul role="list" aria-label="Plazos de conservación de los datos" className="flex flex-col gap-3 md:hidden">
        {RETENTION_RULES.map((rule) => (
          <li key={rule.key} className="rounded-xl bg-surface p-4 ring-1 ring-border">
            <div className="flex items-start justify-between gap-3">
              <p className="text-[15px]/6 font-semibold text-fg">{rule.data}</p>
              <p className="shrink-0 rounded-full bg-surface-2 px-2.5 py-0.5 text-xs/5 font-semibold whitespace-nowrap text-fg">
                {describeRetentionPeriod(rule)}
              </p>
            </div>
            <p className="mt-1 text-sm/6 text-fg-muted">{rule.detail}</p>
            <p className="mt-2 text-sm/6 text-fg">{rule.action}</p>
            <p className="mt-1 text-xs/5 text-fg-muted">{rule.from}</p>
          </li>
        ))}
      </ul>
    </>
  )
}

/**
 * Las 13 secciones de la política (§5.3 de `docs/modulos/privacidad-ley-21719.md`).
 * La usan la página pública y el diálogo del kiosko.
 */
export function PrivacyPolicyContent({ embedded = false }: PrivacyPolicyContentProps) {
  const controller = getPrivacyController()
  const headingTag: HeadingTag = embedded ? 'h3' : 'h2'

  return (
    <div className={embedded ? 'space-y-9' : 'space-y-14'}>
      <PolicySection id="responsable" headingTag={headingTag}>
        <p>
          Esta política explica cómo se tratan los datos personales en el control de acceso del condominio, que funciona
          con Vigilia: la asistente de voz del citófono y del kiosko, las cámaras y el lector de patentes. Se rige por la
          Ley 19.628, modificada por la Ley 21.719.
        </p>
        <dl className="divide-y divide-border/60 rounded-xl bg-surface-2/50 px-5">
          <div className="grid gap-1 py-4 sm:grid-cols-[12rem_1fr] sm:gap-4">
            <dt className="text-sm font-medium text-fg-muted">Responsable del tratamiento</dt>
            <dd className="font-medium text-fg">{controller.name}</dd>
          </div>
          <div className="grid gap-1 py-4 sm:grid-cols-[12rem_1fr] sm:gap-4">
            <dt className="text-sm font-medium text-fg-muted">Contacto de privacidad</dt>
            <dd>
              <ContactValue controller={controller} embedded={embedded} />
            </dd>
          </div>
          <div className="grid gap-1 py-4 sm:grid-cols-[12rem_1fr] sm:gap-4">
            <dt className="text-sm font-medium text-fg-muted">Rol de Vigilia</dt>
            <dd>
              Encargado del tratamiento: es la plataforma tecnológica que usa la administración y trata los datos por
              cuenta de ella y según sus instrucciones.
            </dd>
          </div>
        </dl>
      </PolicySection>

      <PolicySection id="datos" headingTag={headingTag}>
        <ul role="list" className="grid gap-3 sm:grid-cols-2">
          {DATA_CATEGORIES.map((category) => (
            <li key={category.title} className="rounded-xl p-4 ring-1 ring-border">
              <p className="font-semibold text-fg">{category.title}</p>
              <p className="mt-1 text-sm/6">{category.detail}</p>
            </li>
          ))}
        </ul>
        <p>
          Salvo el rostro, que se trata como dato sensible (el registro, solo si tú lo autorizas, y la comparación en las
          cámaras donde el condominio la activa; ver la sección 12), son datos personales comunes. La voz no se usa para
          identificar a nadie.
        </p>
      </PolicySection>

      <PolicySection id="finalidades" headingTag={headingTag}>
        <p>Cada uso de los datos tiene una base de licitud del artículo 13 de la ley:</p>
        <dl className="divide-y divide-border/60 border-y border-border/60">
          {PURPOSES.map((item) => (
            <div key={item.purpose} className="grid gap-1 py-4 md:grid-cols-2 md:gap-6">
              <dt className="font-medium text-fg">{item.purpose}</dt>
              <dd className="text-sm/6">{item.basis}</dd>
            </div>
          ))}
        </dl>
        <p>Los datos no se usan para publicidad ni para fines distintos de los descritos.</p>
      </PolicySection>

      <PolicySection id="encargados" headingTag={headingTag}>
        <p>
          Estos proveedores tratan datos por encargo, solo para prestar su servicio. Fuera de ellos, los datos se
          comunican a una autoridad solo cuando una ley o un tribunal lo exige.
        </p>
        <ul role="list" className="grid gap-4 md:grid-cols-2">
          {PROCESSORS.map((processor) => (
            <li
              key={processor.name}
              className="flex flex-col rounded-xl p-5 ring-1 ring-border"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="font-semibold text-fg">{processor.name}</p>
                <p className="text-xs font-medium text-fg-muted">{processor.location}</p>
              </div>
              <p className="mt-2 text-sm/6">{processor.service}</p>
              <p className="mt-2 text-sm/6">
                <Strong>Datos:</Strong> {processor.data}
              </p>
              {processor.note && (
                <p className="mt-3 rounded-lg bg-warning/10 px-3 py-2 text-sm/6 text-warning">
                  {processor.note}
                </p>
              )}
            </li>
          ))}
        </ul>
        <div className="rounded-xl bg-surface-2/50 p-5">
          <p className="font-semibold text-fg">Otros terceros: fuentes tipográficas</p>
          <p className="mt-1 text-sm/6">
            Al abrir la aplicación o esta página, tu navegador descarga las fuentes tipográficas desde servidores
            externos, que reciben tu dirección IP y datos técnicos del navegador:
          </p>
          <ul role="list" className="mt-2 space-y-1 text-sm/6">
            {THIRD_PARTY_FONT_PROVIDERS.map((provider) => (
              <li key={provider.name}>
                <Strong>{provider.name}</Strong> ({provider.detail}; {provider.hosts.join(', ')}).
              </li>
            ))}
          </ul>
        </div>
      </PolicySection>

      <PolicySection id="transferencias" headingTag={headingTag}>
        <p>
          Algunos datos salen de Chile. La voz, la transcripción y las imágenes que procesa <Strong>OpenAI</Strong> se
          tratan en <Strong>Estados Unidos</Strong>, bajo su acuerdo de tratamiento de datos (DPA). Las imágenes que
          guarda <Strong>Cloudflare</Strong> y el hosting también pueden estar fuera de Chile, igual que los servidores
          de las fuentes tipográficas, que reciben tu dirección IP. La base de datos, con los códigos del rostro y
          los resultados de la comparación, está en servidores ubicados en Alemania, fuera de Chile.
        </p>
        <p>
          La Agencia de Protección de Datos Personales aún no publica la lista de países con un nivel de protección
          adecuado. Cuando lo haga, se revisará este sustento y se actualizará esta sección.
        </p>
      </PolicySection>

      <PolicySection id="conservacion" headingTag={headingTag}>
        <p>
          Los datos se guardan solo el tiempo necesario. Al vencer cada plazo, el sistema los borra o los anonimiza de forma
          automática; los registros en curso, como una visita activa, no se tocan hasta que terminan.
        </p>
        <RetentionTable />
        <p className="text-sm/6">
          Tus datos de residente (perfil, familia y vehículos) se conservan mientras tu cuenta esté activa. Además, OpenAI
          conserva sus propios registros de monitoreo de abuso hasta {AI_PROVIDER_ABUSE_LOG_DAYS} días.
        </p>
      </PolicySection>

      <PolicySection id="seguridad" headingTag={headingTag}>
        <BulletList items={SECURITY_MEASURES} />
        <p>
          Ningún sistema es infalible. Si ocurre una brecha que pueda afectar tus datos, la administración la informará a
          la Agencia de Protección de Datos Personales y, cuando corresponda, a las personas afectadas.
        </p>
      </PolicySection>

      <PolicySection id="derechos" headingTag={headingTag}>
        <ul role="list" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {RIGHTS.map((right) => (
            <li key={right.name} className="rounded-xl bg-surface-2/50 p-4">
              <p className="font-semibold text-fg">{right.name}</p>
              <p className="mt-1 text-sm/6">{right.detail}</p>
            </li>
          ))}
        </ul>

        <div>
          <p className="font-semibold text-fg">Cómo ejercerlos</p>
          <ol className="mt-3 space-y-3">
            <li className="grid grid-cols-[1.75rem_1fr] gap-2">
              <span aria-hidden="true" className="font-mono text-sm text-accent">1.</span>
              <span>
                {controller.contactEmail === null ? (
                  <>
                    Escribe al correo de contacto de la administración; si no lo tienes, pídelo en la administración o en
                    la conserjería del condominio.
                  </>
                ) : (
                  <>
                    Escribe a <ContactValue controller={controller} embedded={embedded} />.
                  </>
                )}{' '}
                Indica tu nombre, el derecho que quieres ejercer y un dato que permita encontrar tus registros, como tu
                RUT o una patente.
              </span>
            </li>
            <li className="grid grid-cols-[1.75rem_1fr] gap-2">
              <span aria-hidden="true" className="font-mono text-sm text-accent">2.</span>
              <span>Se te puede pedir que acredites tu identidad, para no entregar tus datos a otra persona.</span>
            </li>
            <li className="grid grid-cols-[1.75rem_1fr] gap-2">
              <span aria-hidden="true" className="font-mono text-sm text-accent">3.</span>
              <span>
                La respuesta llega en un plazo de <Strong>{RIGHTS_RESPONSE_DAYS} días corridos</Strong>, prorrogable una
                vez por otros {RIGHTS_RESPONSE_DAYS} días. Si se prorroga, se te avisa.
              </span>
            </li>
            <li className="grid grid-cols-[1.75rem_1fr] gap-2">
              <span aria-hidden="true" className="font-mono text-sm text-accent">4.</span>
              <span>Ejercer tus derechos es gratuito.</span>
            </li>
          </ol>
        </div>

        <div className="rounded-xl bg-selected p-5">
          <p className="font-semibold text-fg">¿Tienes cuenta de residente?</p>
          <p className="mt-1 text-sm/6 text-fg">
            Puedes descargar tus datos cuando quieras desde{' '}
            {embedded ? (
              <Strong>Mi perfil</Strong>
            ) : (
              <Link
                to={PROFILE_PRIVACY_PATH}
                className="font-medium text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent"
              >
                Mi perfil
              </Link>
            )}
            , en <Strong>Privacidad y mis datos → Descargar mis datos</Strong> (acceso y portabilidad), y corregir tus
            datos de contacto en Información personal. El archivo incluye:
          </p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm/6 text-fg">
            {DATA_EXPORT_CONTENTS.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="mt-2 text-sm/6 text-fg">
            No incluye {DATA_EXPORT_EXCLUDED}: esos datos se piden por correo, como se indica arriba.
          </p>
        </div>

        <p className="text-sm/6">
          Si pides una copia de imágenes de las cámaras, se entrega con las demás personas difuminadas.
        </p>
      </PolicySection>

      <PolicySection id="reclamo" headingTag={headingTag}>
        <p>
          Si no recibes respuesta dentro del plazo o no estás de acuerdo con ella, puedes presentar un reclamo ante la{' '}
          <Strong>Agencia de Protección de Datos Personales</Strong>.
        </p>
      </PolicySection>

      <PolicySection id="fuentes" headingTag={headingTag}>
        <BulletList items={SOURCES} />
      </PolicySection>

      <PolicySection id="decisiones" headingTag={headingTag}>
        <BulletList items={AUTOMATED_DECISIONS} />
        <p>
          <Strong>Una negativa nunca es definitiva sin una persona:</Strong> el residente o la conserjería tienen la
          última palabra.
        </p>
      </PolicySection>

      <PolicySection id="biometria" headingTag={headingTag}>
        <p>
          <Strong>Registrar tu rostro es opcional y solo se hace con tu autorización.</Strong> Es solo para personas
          mayores de 18 años. Se autoriza en un paso aparte, distinto de aceptar esta política, y puedes revocarlo cuando
          quieras desde Mi perfil, en Reconocimiento en el acceso: al revocar, se borran tus códigos y tus recortes, y también los
          resultados de la comparación asociados a ti. Si no lo autorizas, todo lo demás funciona igual.
        </p>
        <p>
          <Strong>Qué se guarda.</Strong> Por cada toma que registras, un código numérico de tu rostro, que no permite
          reconstruir la foto, y un recorte pequeño del rostro. La foto original no se guarda. También se guarda tu
          autorización, con la fecha en que la diste y la versión del texto que aceptaste, y datos técnicos de la
          conexión (dirección IP y navegador) como evidencia. Los códigos quedan en la base de datos del sistema y los
          recortes en Cloudflare, junto con las demás imágenes.
        </p>
        <p>
          <Strong>Por cuánto tiempo.</Strong> Mientras dure tu autorización, y como máximo {RETENTION_DAYS.faceInactive}{' '}
          días sin actividad registrada en el sistema: pasado ese plazo la autorización caduca y se borran tus códigos y
          tus recortes. Si revocas la autorización, el código numérico se borra en el momento y el recorte también; si
          el almacenamiento falla en ese instante, el recorte se borra en el siguiente barrido diario. Si tu cuenta se
          da de baja o se anonimiza, también se borran.
        </p>
        <p>
          <Strong>Constancia de tu autorización.</Strong> Al revocar, el sistema conserva el registro de tu autorización
          marcado como revocado, con su fecha, la versión del texto que aceptaste, tu edad registrada y el motivo de la
          revocación. No incluye códigos ni recortes. La dirección IP y el navegador desde donde la diste se conservan
          hasta {RETENTION_DAYS.faceConsentEvidence} días después de la revocación y luego se borran; si pides la
          supresión de tus datos, se borran de inmediato.
        </p>
        <p>
          <Strong>Copias de respaldo.</Strong> {BACKUP_COPIES_NOTE}
        </p>
        <p>
          <Strong>Para qué se usa.</Strong> El registro existe para que el sistema pueda reconocerte como residente.
          Cuando el condominio lo activa en una cámara de acceso peatonal, el sistema compara el rostro de quien cruza con
          los rostros registrados. Hoy funciona en modo de prueba: el resultado solo lo ve la administración (y el soporte
          de la plataforma), para medir si el sistema acierta, y un administrador confirma a mano quién era. Esa
          comparación no abre puertas ni portones, no avisa a nadie, y ni los conserjes ni los residentes ven el
          resultado. Si el reconocimiento llegara a abrir accesos o a tener otro efecto, se publicará una versión nueva de
          esta política. Tus tomas no se usan para entrenar ni ajustar sistemas sin tu autorización.
        </p>
        <div className="rounded-xl bg-surface-2/50 p-5">
          <p className="font-semibold text-fg">
            Si cruzas por una cámara con comparación y no registraste tu rostro
          </p>
          <p className="mt-2 text-sm/6">
            En esas cámaras el sistema procesa el rostro de todas las personas que cruzan, también el de quienes no se
            registraron, porque no hay forma de saber antes de comparar si alguien está registrado. Tu rostro se procesa
            de forma transitoria: el código numérico se calcula en memoria y se descarta, sin guardarse. Lo único que
            queda, junto al registro del paso, es que no hubo identificación, el motivo y un número de parecido, sin tu
            nombre ni vínculo con ninguna persona. Eso se borra con la foto del paso, a los {RETENTION_DAYS.faceComparison}{' '}
            días.
          </p>
        </div>
        <p>
          <Strong>Si el sistema te identifica.</Strong> Cuando registraste tu rostro y el sistema te identifica en un
          paso, se guarda que fuiste tú (y, si un administrador lo revisa, a quién confirmó que era), con números de
          parecido, la cámara, la hora y la foto del paso. Se conserva el mismo plazo que la foto del paso:{' '}
          {RETENTION_DAYS.faceComparison} días. Si revocas tu autorización, si caduca o si tu cuenta se da de baja o se
          anonimiza, se borran de inmediato los resultados asociados a ti y no queda ningún vínculo contigo.
        </p>
        <p>
          <Strong>Control de duplicados.</Strong> Para detectar registros repetidos, la administración puede ver si dos
          cuentas del condominio registraron rostros muy parecidos. Solo ve los nombres de las dos cuentas y un número de
          parecido, nunca imágenes ni códigos.
        </p>
        <p>
          <Strong>Quién puede verlo.</Strong> La administración y el operador de la plataforma (soporte) pueden ver
          quién autorizó el registro, la fecha y cuántas tomas tiene cada persona, nunca las imágenes. Los resultados de
          la comparación los ve solo la administración con permiso para revisarlos, y el soporte; cada lectura y cada
          confirmación queda en la auditoría. Si una persona se lo pide, la administración puede revocar su registro, y
          eso queda anotado en la auditoría.
        </p>
        <p>
          <Strong>Dónde se guardan.</Strong> La base de datos, que incluye los códigos del rostro y los resultados de la
          comparación, está en servidores ubicados en Alemania, fuera de Chile, como indica el texto de la autorización.
          Las imágenes y los recortes se guardan en Cloudflare, junto con las demás imágenes del sistema.
          {/* TODO(policy): confirm Cloudflare R2 storage region */}
        </p>
        <p>
          <Strong>Voz.</Strong> No usamos la voz para identificar a nadie: la asistente la usa solo para conversar contigo
          durante la llamada, y el audio no se guarda.
        </p>
        <p>
          <Strong>Registro de personas en la puerta.</Strong> Si la administración lo activa en una cámara, se guarda una
          foto, la dirección (entró o salió) y la hora de quien cruza la puerta. Por sí solo, el registro de personas en la
          puerta solo cuenta quién entra y quién sale: no identifica a nadie ni usa reconocimiento facial. Solo si además
          la administración activa la comparación de rostros en esa cámara, se compara el rostro de quien cruza, como se
          explica más arriba. La foto y el registro se guardan en Cloudflare, el proveedor de almacenamiento de la
          aplicación; no se envían a la inteligencia artificial ni se usan para otros fines. La foto se elimina a los{' '}
          {RETENTION_DAYS.images} días y el registro, a los {RETENTION_DAYS.pedestrianLog} días.
        </p>
        <p>
          <Strong>Recorte del rostro.</Strong> Esta opción está apagada por defecto. Si la administración la activa en una
          cámara de acceso peatonal, además de la foto del paso se guarda un recorte del rostro de quien cruza, para que
          la foto sea útil al revisar un paso. Con esa opción sola, el recorte <Strong>no se usa para identificar a nadie</Strong> ni se
          convierte en una plantilla biométrica; solo si la comparación está activada en esa cámara, el rostro se compara
          como se explica más arriba. Se almacena en Cloudflare, igual que la foto del paso, y se elimina a los{' '}
          {RETENTION_DAYS.images} días, el mismo plazo que la foto. Es distinto del registro de tu rostro que autorizas
          aparte, descrito más arriba.
        </p>
      </PolicySection>

      <PolicySection id="version" headingTag={headingTag}>
        <p>
          Versión <Strong>{PRIVACY_POLICY_VERSION}</Strong>, vigente desde el{' '}
          <time dateTime={PRIVACY_POLICY_EFFECTIVE_DATE}>{PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}</time>.
        </p>
        <p>
          Si esta política cambia, la nueva versión se publica en esta página con su fecha. Si el cambio es relevante,
          también se avisa por los canales del condominio.
        </p>
      </PolicySection>
    </div>
  )
}
