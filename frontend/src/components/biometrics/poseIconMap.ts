import type { ComponentType, SVGProps } from 'react'
import { DownPoseIcon, FrontPoseIcon, LeftPoseIcon, RightPoseIcon, UpPoseIcon } from '@/components/biometrics/poseIcons'
import type { BiometricPose } from '@/types/biometrics'

/** Cada posición con su silueta (decorativa; el nombre va siempre escrito al lado). */
export const POSE_ICONS: Readonly<Record<BiometricPose, ComponentType<SVGProps<SVGSVGElement>>>> = {
  front: FrontPoseIcon,
  left: LeftPoseIcon,
  right: RightPoseIcon,
  down: DownPoseIcon,
  up: UpPoseIcon,
}
