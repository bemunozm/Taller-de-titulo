import { CheckBadgeIcon, DocumentTextIcon, KeyIcon, ShieldCheckIcon, UsersIcon } from '@heroicons/react/24/outline'
import type { ComponentType, SVGProps } from 'react'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'

interface PrivacySummaryItem {
  title: string
  body: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

/**
 * Resumen de la política en cuatro bloques más los derechos. Es la fuente única de esos textos: la usan el paso
 * "Privacidad" del asistente y la pantalla de primera aceptación (`PolicyUpdateView`).
 */
const PRIVACY_SUMMARY_ITEMS: ReadonlyArray<PrivacySummaryItem> = [
  {
    icon: DocumentTextIcon,
    title: 'Qué datos usamos',
    body: `Tu nombre, RUT, correo y teléfono; las patentes de tus vehículos; las visitas que registras; y las imágenes de las cámaras del acceso, que se borran a los ${RETENTION_DAYS.images} días.`,
  },
  {
    icon: CheckBadgeIcon,
    title: 'Para qué los usamos',
    body: 'Para abrir el portón a quien corresponde, avisarte cuando llega una visita y cuidar la seguridad del condominio. No los usamos para publicidad ni para fines distintos de los que describe la política.',
  },
  {
    icon: UsersIcon,
    title: 'Quiénes más los procesan',
    body: 'Algunos datos los procesan proveedores que nos prestan servicio: almacenamiento de imágenes, correo, alojamiento y OpenAI (voz y análisis de imágenes). Algunos están fuera de Chile. La política los detalla uno por uno.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Reconocimiento de tu rostro',
    body: 'El registro de tu rostro es opcional y se autoriza aparte. Donde el condominio activa la comparación en el acceso, solo la administración ve el resultado y no abre nada. No usamos tu voz para identificarte.',
  },
  {
    icon: KeyIcon,
    title: 'Tus derechos',
    body: 'En Mi perfil, en “Privacidad y mis datos”, puedes descargar tus datos y escribir a la administración para pedir verlos, corregirlos o borrarlos.',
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
