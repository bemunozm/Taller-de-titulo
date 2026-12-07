import { useEffect, useImperativeHandle, type Ref } from 'react'
import { playerMock } from './playerMock'

interface MockCameraPlayerProps {
  ref?: Ref<unknown>
  videoRef?: Ref<HTMLVideoElement>
  onStatusChange?: (status: never) => void
}

/** Sustituto de `CameraPlayer` para pruebas: un `<video>` con el estado que diga `playerMock`. */
export function CameraPlayer({ ref, videoRef, onStatusChange }: MockCameraPlayerProps) {
  useImperativeHandle(ref, () => ({ retry: playerMock.retry, capturePhoto: async () => undefined, toggleFullscreen: () => undefined }), [])
  useEffect(() => {
    ;(onStatusChange as ((status: string) => void) | undefined)?.(playerMock.status)
  }, [onStatusChange])
  return <video data-testid="video" ref={videoRef} />
}

export default CameraPlayer
