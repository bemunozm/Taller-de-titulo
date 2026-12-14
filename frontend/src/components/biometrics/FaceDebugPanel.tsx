import type { FaceDebugInfo } from '@/hooks/useFaceCaptureController'

function show(value: number | null | undefined): string {
  return typeof value === 'number' ? value.toFixed(3) : '-'
}

function holdText(info: FaceDebugInfo): string {
  if (info.autoCaptureReady) return 'listo'
  const remaining = info.phone?.holdRemainingMs
  return typeof remaining === 'number' ? `faltan ${remaining} ms` : 'sin contar'
}

/**
 * Diagnóstico de la guía de ángulo: solo aparece con `?faceDebug=1` en la URL. Muestra lo que mide el teléfono (crudo y
 * suavizado), el estado de la zona con histéresis, la quietud de la cabeza, lo que falta para el disparo y, si la última foto fue rechazada,
 * lo que midió el servidor. Son números de pose, sin imágenes ni datos
 * personales, y no se envían a ningún lado.
 */
export function FaceDebugPanel({ info }: { info: FaceDebugInfo }) {
  return (
    <dl data-testid="face-debug" className="grid grid-cols-2 gap-x-3 gap-y-0.5 rounded-xl bg-fg/5 px-3 py-2 font-mono text-[11px] leading-tight text-fg-muted">
      <dt>Guía</dt>
      <dd>
        {info.guideStatus} / {info.guidanceStatus}
      </dd>
      <dt>Crudo yaw / pitch</dt>
      <dd>
        {show(info.phone?.rawYaw)} / {show(info.phone?.rawPitch)}
      </dd>
      <dt>Suavizado yaw / pitch</dt>
      <dd>
        {show(info.phone?.yaw)} / {show(info.phone?.pitch)}
      </dd>
      <dt>Zona (histéresis)</dt>
      <dd>{info.phone?.inZone ? 'dentro' : 'fuera'}</dd>
      <dt>Escala (px) · caras</dt>
      <dd>
        {info.phone?.scalePx ?? '-'} · {info.faces}
      </dd>
      <dt>Quietud Δyaw / Δpitch (límite)</dt>
      <dd>
        {show(info.phone?.stillDeltaYaw)} / {show(info.phone?.stillDeltaPitch)} ({show(info.phone?.stillMaxDelta)}) · {info.phone ? (info.phone.still ? 'quieto' : 'moviéndose') : '-'}
      </dd>
      <dt>Disparo</dt>
      <dd>{holdText(info)}</dd>
      <dt>Servidor yaw / pitch</dt>
      <dd>{info.server ? `${show(info.server.yaw)} / ${show(info.server.pitch)} (${info.server.reason}, ${info.server.detectedPose ?? '-'})` : '-'}</dd>
    </dl>
  )
}
