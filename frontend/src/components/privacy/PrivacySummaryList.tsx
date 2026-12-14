import { CheckBadgeIcon, DocumentTextIcon, KeyIcon, ShieldCheckIcon, UsersIcon } from '@heroicons/react/24/outline'
import type { ComponentType, SVGProps } from 'react'
import { RETENTION_DAYS, RIGHTS_RESPONSE_DAYS } from '@/helpers/privacyPolicy'

interface PrivacySummaryItem {
  title: string
  body: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

/**
 * Resumen de la política (el "Resumen en 1 minuto" de `01-politica-de-privacidad.md`) en cinco bloques. Es la
 * fuente única de esos textos en la aplicación: la usan el paso "Privacidad" del asistente y la pantalla de
 * primera aceptación (`PolicyUpdateView`). Los plazos salen de las constantes del backend.
 */
const PRIVACY_SUMMARY_ITEMS: ReadonlyArray<PrivacySummaryItem> = [
  {
    icon: DocumentTextIcon,
    title: 'Qué datos usamos',
    body: `Tu identificación y contacto, tu unidad y tus vehículos, las visitas, las imágenes de las cámaras del acceso, las patentes y la conversación con la asistente de voz. Las imágenes se borran a los ${RETENTION_DAYS.images} días.`,
  },
  {
    icon: CheckBadgeIcon,
    title: 'Para qué los usamos',
    body: 'Para administrar el condominio, controlar el acceso y cuidar la seguridad. No se venden datos, no se usan para publicidad y no se usan para entrenar sistemas de inteligencia artificial sin tu autorización.',
  },
  {
    icon: UsersIcon,
    title: 'Quién decide y quién los procesa',
    body: 'La comunidad de copropietarios, representada por su administración, decide sobre tus datos. Un operador mantiene la plataforma por encargo suyo, con proveedores como OpenAI (voz y análisis de imágenes), de correo y de almacenamiento; algunos están fuera de Chile (Alemania y Estados Unidos). La política los detalla uno por uno.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Reconocimiento de tu rostro',
    body: 'Solo se registra si tú lo autorizas aparte; es opcional y para mayores de 18 años. Donde el condominio activa la comparación en el acceso, el sistema procesa el rostro de todas las personas que cruzan, pero a quien no se registró no se le guarda el código del rostro. No usamos tu voz para identificarte.',
  },
  {
    icon: KeyIcon,
    title: 'Tus derechos',
    body: `Acceso, rectificación, supresión, oposición, portabilidad y más. Ejercerlos es gratis y la respuesta llega en ${RIGHTS_RESPONSE_DAYS} días corridos. En Mi perfil, en “Privacidad y mis datos”, puedes descargar tus datos y escribir a la administración.`,
  },
]

export function PrivacySummaryList() {
  return (
    <dl className="flex flex-col divide-y divide-hairline">
      {PRIVACY_SUMMARY_ITEMS.map(({ title, body, icon: SummaryIcon }) => (
        <div key={title} className="flex items-start gap-3.5 py-4 first:pt-0 last:pb-0">
          <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-muted">
            <SummaryIcon className="size-[18px]" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="text-[15px] font-semibold text-fg">{title}</dt>
            <dd className="text-sm leading-relaxed text-fg-muted">{body}</dd>
          </div>
        </div>
      ))}
    </dl>
  )
}
