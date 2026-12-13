import type { FaceDebugInfo } from '@/hooks/useFaceCaptureController'

function show(value: number | null | undefined): string {
  return typeof value === 'number' ? value.toFixed(3) : '-'
}

/**
 * Diagnóstico de la guía de ángulo: solo aparece con `?faceDebug=1` en la URL. Muestra lo que mide el teléfono y,
 * si la última foto fue rechazada, lo que midió el servidor. Son números de pose, sin imágenes ni datos
 * personales, y no se envían a ningún lado.
 */
export function FaceDebugPanel({ info }: { info: FaceDebugInfo }) {
  return (
    <dl data-testid="face-debug" className="grid grid-cols-2 gap-x-3 gap-y-0.5 rounded-xl bg-fg/5 px-3 py-2 font-mono text-[11px] leading-tight text-fg-muted">
      <dt>Guía</dt>
      <dd>
        {info.guideStatus} / {info.guidanceStatus}
      </dd>
      <dt>Teléfono yaw / pitch</dt>
      <dd>
        {show(info.phone?.yaw)} / {show(info.phone?.pitch)}
      </dd>
      <dt>Escala (px) · caras</dt>
      <dd>
        {info.phone?.scalePx ?? '-'} · {info.faces}
      </dd>
      <dt>Disparo listo</dt>
      <dd>{info.autoCaptureReady ? 'sí' : 'no'}</dd>
      <dt>Servidor yaw / pitch</dt>
      <dd>{info.server ? `${show(info.server.yaw)} / ${show(info.server.pitch)} (${info.server.reason}, ${info.server.detectedPose ?? '-'})` : '-'}</dd>
    </dl>
  )
}
