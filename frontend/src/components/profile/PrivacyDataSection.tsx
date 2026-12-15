import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowDownTrayIcon, ChevronRightIcon, EnvelopeIcon } from '@heroicons/react/24/outline'
import { CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { DATA_EXPORT_ERROR_MESSAGE, downloadMyDataExport, type DataExportFile } from '@/api/PrivacyAPI'
import { saveBlobAsFile } from '@/helpers/download'
import {
  DATA_EXPORT_CONTENTS,
  DATA_EXPORT_EXCLUDED,
  MISSING_PRIVACY_CONTACT_TEXT,
  PRIVACY_POLICY_ROUTE,
  RIGHTS_RESPONSE_DAYS,
  getPrivacyController,
} from '@/helpers/privacyPolicy'
import { Block, SectionHeader } from './ProfileParts'

/**
 * Derechos del titular desde su perfil (Ley 21.719): "Descargar mis datos"
 * (`GET /auth/me/data-export`, acceso y portabilidad) y cómo ejercer el resto.
 */
export function PrivacyDataSection() {
  const controller = getPrivacyController()
  const [downloadedFile, setDownloadedFile] = useState<string | null>(null)

  const { mutate, isPending, error } = useMutation<DataExportFile, Error>({
    mutationFn: () => downloadMyDataExport(),
    onMutate: () => {
      setDownloadedFile(null)
    },
    onSuccess: ({ blob, filename }) => {
      saveBlobAsFile(blob, filename)
      setDownloadedFile(filename)
    },
  })

  const errorMessage = error ? error.message || DATA_EXPORT_ERROR_MESSAGE : null

  return (
    <div className="flex flex-col">
      <SectionHeader title="Privacidad y mis datos" lead="Qué datos tuyos hay en Vigilia y cómo ejercer tus derechos." className="pb-6" />

      <Block title="Descargar mis datos" id="descargar-mis-datos">
        <p className="text-sm text-fg-muted">
          Una copia de tus datos en un archivo JSON, para que la guardes o la lleves a otro servicio (derechos de acceso y portabilidad).
        </p>
        <p className="mt-4 text-[13px] font-semibold text-fg">El archivo incluye</p>
        <ul className="mt-2 space-y-1.5 text-sm text-fg sm:columns-2 sm:gap-x-8">
          {DATA_EXPORT_CONTENTS.map((item) => (
            <li key={item} className="flex gap-2.5 break-inside-avoid">
              <span aria-hidden="true" className="mt-2 size-1 shrink-0 rounded-full bg-fg-muted" />
              {item}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-fg-muted">
          No incluye {DATA_EXPORT_EXCLUDED}. Esos se piden por correo a la administración (mira "Tus otros derechos").
        </p>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button color="brand" className={clsx(BRAND_BUTTON_FIT, 'w-full sm:w-auto')} onClick={() => mutate()} disabled={isPending}>
            <ArrowDownTrayIcon data-slot="icon" aria-hidden="true" />
            {isPending ? 'Preparando archivo…' : 'Descargar mis datos (JSON)'}
          </Button>
          <p className="text-xs text-fg-muted">La descarga se limita a unas pocas veces por hora.</p>
        </div>

        <div aria-live="polite">
          {downloadedFile !== null && !isPending && (
            <p role="status" className="mt-4 flex items-start gap-2 rounded-xl bg-success/12 px-4 py-3 text-sm text-fg">
              <CheckCircleIcon aria-hidden="true" className="mt-0.5 size-4 flex-none text-success" />
              <span>
                <strong className="font-semibold">Descarga lista:</strong> <span className="font-mono break-all">{downloadedFile}</span>. Guárdalo en
                un lugar seguro, porque tiene tus datos personales.
              </span>
            </p>
          )}
        </div>
        {errorMessage !== null && !isPending && (
          <p role="alert" className="mt-4 flex items-start gap-2 text-sm text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-4 flex-none" />
            <span>{errorMessage}</span>
          </p>
        )}
      </Block>

      <Block title="Tus otros derechos" id="otros-derechos">
        <p className="max-w-xl text-sm text-fg-muted">
          Puedes pedir ver, corregir o borrar tus datos, y oponerte a que se usen. Esas solicitudes las atiende la administración del condominio.
        </p>
        {controller.contactEmail === null ? (
          <p className="mt-3 text-sm text-fg-muted">{MISSING_PRIVACY_CONTACT_TEXT}</p>
        ) : (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <a href={`mailto:${controller.contactEmail}`} className={clsx(SECONDARY_BUTTON, 'w-full sm:w-auto')}>
              <EnvelopeIcon aria-hidden="true" className="size-4" />
              Escribir a la administración
            </a>
            <p className="text-xs text-fg-muted">Responden en hasta {RIGHTS_RESPONSE_DAYS} días.</p>
          </div>
        )}
        <Link
          to={`${PRIVACY_POLICY_ROUTE}#tus-derechos-y-como-ejercerlos`}
          className="mt-4 inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Leer la política de privacidad
          <ChevronRightIcon aria-hidden="true" className="size-4" />
        </Link>
      </Block>
    </div>
  )
}
