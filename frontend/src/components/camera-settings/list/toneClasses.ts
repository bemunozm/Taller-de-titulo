import type { CameraStatusTone } from '@/helpers/cameraStatus'

/** Color del texto de cada tono de estado (tokens del rediseño). */
export const TONE_TEXT: Record<CameraStatusTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  accent: 'text-accent',
  muted: 'text-fg-muted',
}
