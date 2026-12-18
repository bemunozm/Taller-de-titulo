import { useRef, useState } from 'react'
import { toast } from 'react-toastify'
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ExclamationCircleIcon,
  LockClosedIcon,
  PrinterIcon,
  QrCodeIcon,
} from '@heroicons/react/24/outline'
import { VirtualAccessConfirmDialog, type VirtualAccessConfirmKind } from '@/components/virtual-access/VirtualAccessConfirmDialog'
import { VirtualAccessPoster, POSTER_HEIGHT, POSTER_WIDTH } from '@/components/virtual-access/VirtualAccessPoster'
import { VirtualAccessPrint } from '@/components/virtual-access/VirtualAccessPrint'
import { EntranceCamerasSection } from '@/components/virtual-access/EntranceCamerasSection'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { getPrivacyPolicyDisplayUrl } from '@/helpers/privacyPolicy'
import { saveBlobAsFile } from '@/helpers/download'
import { svgToPngBlob } from '@/helpers/posterExport'
import {
  buildVisitorAccessUrl,
  posterFilename,
  VIRTUAL_ACCESS_PERMISSION,
  VIRTUAL_ACCESS_TITLE,
} from '@/helpers/virtualAccess'
import { usePermissions } from '@/hooks/usePermissions'
import { useVirtualAccessAction, useVirtualAccessStatus } from '@/hooks/useVirtualAccess'
import type { VirtualAccessAction } from '@/hooks/useVirtualAccess'
import { getUserFacingErrorMessage } from '@/helpers/httpErrors'

const DATE_FORMAT = new Intl.DateTimeFormat('es-CL', { dateStyle: 'long', timeZone: 'America/Santiago' })

function formatDate(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : DATE_FORMAT.format(date)
}

const SUCCESS_MESSAGE: Record<VirtualAccessAction, string> = {
  enable: 'Acceso por QR activado',
  rotate: 'Afiche nuevo generado. Imprímelo y reemplaza el de la entrada.',
  disable: 'Acceso por QR desactivado',
}

const FAILURE_MESSAGE: Record<VirtualAccessAction, string> = {
  enable: 'No pudimos activar el acceso por QR. Inténtalo de nuevo.',
  rotate: 'No pudimos generar el afiche nuevo. Inténtalo de nuevo.',
  disable: 'No pudimos desactivar el acceso por QR. Inténtalo de nuevo.',
}

function Skeleton() {
  return (
    <div role="status" aria-busy="true" className="grid gap-6 lg:grid-cols-[minmax(0,26rem)_1fr]">
      <span className="sr-only">Cargando el acceso por QR</span>
      <div aria-hidden="true" className="aspect-[18/25] animate-pulse rounded-[22px] bg-surface-2 motion-reduce:animate-none" />
      <div aria-hidden="true" className="h-48 animate-pulse rounded-[22px] bg-surface-2 motion-reduce:animate-none" />
    </div>
  )
}

/**
 * Configuración › Acceso por QR: activa el QR impreso del acceso (kiosco virtual), muestra el afiche para
 * imprimir o descargar, y permite generar uno nuevo o desactivarlo. Solo con el permiso de gestión del acceso
 * por QR (`digital-concierge.virtual-access`), propio del Administrador del condominio.
 */
export function VirtualAccessView() {
  const { hasPermission } = usePermissions()
  const allowed = hasPermission(VIRTUAL_ACCESS_PERMISSION)

  return (
    <div>
      <ModuleHeader title={VIRTUAL_ACCESS_TITLE} subtitle="Un afiche con QR en la entrada para que tus visitas abran la puerta desde su celular." />
      {allowed ? (
        <>
          <VirtualAccessPanel />
          <EntranceCamerasSection />
        </>
      ) : (
        <StateBox
          icon={LockClosedIcon}
          title="No tienes permiso para ver esta pantalla"
          description="Pídele al administrador del condominio que gestione el acceso por QR."
        />
      )}
    </div>
  )
}

function VirtualAccessPanel() {
  const status = useVirtualAccessStatus()
  const action = useVirtualAccessAction()
  const svgRef = useRef<SVGSVGElement>(null)
  const [confirm, setConfirm] = useState<VirtualAccessConfirmKind | null>(null)
  const [isDownloading, setIsDownloading] = useState(false)

  const data = status.data

  const run = (kind: VirtualAccessAction, onDone?: () => void) => {
    action.mutate(kind, {
      onSuccess: () => toast.success(SUCCESS_MESSAGE[kind]),
      onError: (error) => toast.error(getUserFacingErrorMessage(error, FAILURE_MESSAGE[kind])),
      onSettled: onDone,
    })
  }

  const handleDownload = async () => {
    if (!svgRef.current || !data?.accessToken) return
    setIsDownloading(true)
    try {
      const blob = await svgToPngBlob(svgRef.current, POSTER_WIDTH, POSTER_HEIGHT)
      saveBlobAsFile(blob, posterFilename(data.condominiumName))
    } catch {
      toast.error('No pudimos crear la imagen del afiche. Usa Imprimir y guarda como PDF.')
    } finally {
      setIsDownloading(false)
    }
  }

  if (status.isPending) return <Skeleton />

  if (status.isError || !data) {
    return (
      <StateBox
        icon={ExclamationCircleIcon}
        iconClassName="text-danger"
        title="No pudimos cargar el acceso por QR"
        description={getUserFacingErrorMessage(status.error, 'Revisa tu conexión e inténtalo de nuevo.')}
        role="alert"
        action={
          <Button outline onClick={() => status.refetch()}>
            <ArrowPathIcon data-slot="icon" />
            Reintentar
          </Button>
        }
      />
    )
  }

  if (!data.enabled || !data.accessToken) {
    const wasActive = data.createdAt !== null
    return (
      <StateBox
        icon={QrCodeIcon}
        title={wasActive ? 'El acceso por QR está desactivado' : 'Aún no activas el acceso por QR'}
        description={
          wasActive
            ? 'El afiche que estaba pegado en la entrada ya no funciona. Al activarlo de nuevo se crea un afiche nuevo para imprimir.'
            : 'Es un QR impreso que pegas en la entrada. Quien lo escanea con su celular escribe el código de su visita y la puerta se abre, sin instalar nada ni iniciar sesión.'
        }
        action={
          <Button color="brand" onClick={() => run('enable')} disabled={action.isPending}>
            {action.isPending ? 'Activando…' : 'Activar acceso por QR'}
          </Button>
        }
      />
    )
  }

  const condominiumName = data.condominiumName
  const accessUrl = buildVisitorAccessUrl(window.location.origin, data.accessToken)
  const privacyDisplayUrl = getPrivacyPolicyDisplayUrl()
  const since = formatDate(data.createdAt)
  const rotated = formatDate(data.rotatedAt)

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,26rem)_1fr] lg:gap-8">
      <figure className="m-0 overflow-hidden rounded-[22px] border border-hairline bg-white shadow-card">
        <VirtualAccessPoster ref={svgRef} condominiumName={condominiumName} accessUrl={accessUrl} privacyDisplayUrl={privacyDisplayUrl} />
        <figcaption className="sr-only">Vista previa del afiche que se imprime</figcaption>
      </figure>

      <div className="flex flex-col gap-5">
        <section aria-labelledby="virtual-access-status" className="flex flex-col gap-3 rounded-[22px] border border-hairline bg-surface p-5 shadow-card">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id="virtual-access-status" className="text-base font-semibold text-fg">
              Estado
            </h2>
            <StatusChip tone="success" live>
              Activo
            </StatusChip>
          </div>
          <p className="text-sm text-fg-muted">
            {condominiumName ? <span className="font-medium text-fg">{condominiumName}. </span> : null}
            Las visitas escanean el QR del afiche, escriben el código que les compartiste y la puerta se abre.
            {since ? ` Activo desde el ${since}.` : ''}
            {rotated ? ` Último afiche nuevo: ${rotated}.` : ''}
          </p>
          <div className="mt-1 flex flex-wrap gap-2">
            <Button color="brand" onClick={() => window.print()}>
              <PrinterIcon data-slot="icon" />
              Imprimir afiche
            </Button>
            <Button outline onClick={handleDownload} disabled={isDownloading}>
              <ArrowDownTrayIcon data-slot="icon" />
              {isDownloading ? 'Preparando…' : 'Descargar PNG'}
            </Button>
          </div>
        </section>

        <section aria-labelledby="virtual-access-manage" className="flex flex-col gap-3 rounded-[22px] border border-hairline bg-surface p-5 shadow-card">
          <h2 id="virtual-access-manage" className="text-base font-semibold text-fg">
            Cambiar o apagar el afiche
          </h2>
          <p className="text-sm text-fg-muted">
            Si el afiche se perdió o crees que no debería estar en circulación, genera uno nuevo: el impreso deja de servir al instante.
          </p>
          <div className="mt-1 flex flex-wrap gap-2">
            <Button outline onClick={() => setConfirm('rotate')} disabled={action.isPending}>
              Generar un afiche nuevo
            </Button>
            <Button plain onClick={() => setConfirm('disable')} disabled={action.isPending}>
              <span className="text-danger">Desactivar</span>
            </Button>
          </div>
        </section>
      </div>

      <VirtualAccessPrint condominiumName={condominiumName} accessUrl={accessUrl} privacyDisplayUrl={privacyDisplayUrl} />

      <VirtualAccessConfirmDialog
        kind={confirm}
        isPending={action.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={(kind) => run(kind, () => setConfirm(null))}
      />
    </div>
  )
}
