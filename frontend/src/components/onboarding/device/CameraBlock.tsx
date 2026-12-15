import { CameraIcon } from '@heroicons/react/24/outline'
import { DeviceBlock, type DeviceBlockStatus } from '@/components/onboarding/device/DeviceBlock'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { useBrowserCameraPermission, type BrowserCameraPermissionState } from '@/hooks/useBrowserCameraPermission'

const STATUS: Record<BrowserCameraPermissionState, DeviceBlockStatus> = {
  prompt: 'pending',
  asking: 'pending',
  granted: 'done',
  denied: 'pending',
  unavailable: 'unavailable',
  error: 'pending',
}

/**
 * Bloque "Cámara": explica para qué se usa y la pide solo cuando la persona toca "Permitir cámara". La cámara
 * se enciende un instante para que el navegador pregunte y se apaga enseguida; no se guarda ninguna imagen. El
 * micrófono no se pide aquí (solo lo usa el kiosco).
 */
export function CameraBlock() {
  const camera = useBrowserCameraPermission()
  const { state, request } = camera

  return (
    <DeviceBlock
      icon={CameraIcon}
      title="Cámara"
      status={STATUS[state]}
      description="La usamos para tu foto de perfil y, si lo autorizas, para registrar tu rostro. Solo se enciende cuando tú lo pides."
    >
      {state === 'granted' ? (
        <p role="status" className="text-sm text-fg">
          Listo: Vigilia puede usar la cámara cuando se lo pidas.
        </p>
      ) : state === 'denied' ? (
        <div className="flex flex-col items-start gap-3">
          <p role="status" className="text-sm text-fg">
            La cámara está bloqueada. Para reactivarla, abre los ajustes del sitio (el candado o el icono junto a la dirección), entra a Permisos y elige Permitir en Cámara. En iPhone, está en Ajustes, en Safari.
          </p>
          <Button type="button" color="brand" className={BRAND_BUTTON_FIT} onClick={request}>
            Ya la permití, volver a probar
          </Button>
        </div>
      ) : state === 'unavailable' ? (
        <p role="status" className="text-sm text-fg-muted">
          Este equipo no tiene una cámara disponible. No pasa nada: puedes subir tu foto de perfil desde la galería.
        </p>
      ) : (
        <div className="flex flex-col items-start gap-2">
          {state === 'error' ? (
            <p role="alert" className="text-sm font-medium text-danger">
              No pudimos encender la cámara. Puede que otra aplicación la esté usando: ciérrala e inténtalo de nuevo.
            </p>
          ) : null}
          <Button
            type="button"
            color="brand"
            className={BRAND_BUTTON_FIT}
            disabled={state === 'asking'}
            aria-busy={state === 'asking' || undefined}
            onClick={request}
          >
            {state === 'asking' ? 'Esperando tu respuesta…' : state === 'error' ? 'Reintentar' : 'Permitir cámara'}
          </Button>
        </div>
      )}
    </DeviceBlock>
  )
}
