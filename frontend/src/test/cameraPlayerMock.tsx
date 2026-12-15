import { useEffect, useImperativeHandle, type Ref } from 'react'
import type { StreamQuality } from '@/types/index'
import { playerMock } from './playerMock'

interface MockCameraPlayerProps {
  ref?: Ref<unknown>
  videoRef?: Ref<HTMLVideoElement>
  quality?: StreamQuality
  onStatusChange?: (status: never) => void
}

/** Sustituto de `CameraPlayer` para pruebas: un `<video>` con el estado que diga `playerMock` y la calidad pedida en `data-quality`. */
export function CameraPlayer({ ref, videoRef, quality, onStatusChange }: MockCameraPlayerProps) {
  useImperativeHandle(ref, () => ({ retry: playerMock.retry, capturePhoto: async () => undefined, toggleFullscreen: () => undefined }), [])
  useEffect(() => {
    ;(onStatusChange as ((status: string) => void) | undefined)?.(playerMock.status)
  }, [onStatusChange])
  return <video data-testid="video" data-quality={quality ?? 'main'} ref={videoRef} />
}

export default CameraPlayer
