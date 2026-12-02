import type { ComponentType } from 'react'
import {
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiErrorWarningLine,
  RiInformationLine,
} from '@remixicon/react'
import type { ChipColor } from '@/components/base/badges/chip'
import type { TraceLevel } from './meta'

type IconComponent = ComponentType<{
  className?: string
  'aria-hidden'?: boolean | 'true' | 'false'
}>

export const TRACE_LEVEL_ICONS: Record<TraceLevel, IconComponent> = {
  success: RiCheckboxCircleLine,
  info: RiInformationLine,
  warning: RiErrorWarningLine,
  error: RiCloseCircleLine,
}

export const TRACE_LEVEL_ICON_CLASSES: Record<TraceLevel, string> = {
  success: 'text-status-lime-text',
  info: 'text-status-blue-text',
  warning: 'text-status-orange-text',
  error: 'text-status-rose-text',
}

export const TRACE_LEVEL_CHIP_COLORS: Record<TraceLevel, ChipColor> = {
  success: 'lime',
  info: 'blue',
  warning: 'orange',
  error: 'rose',
}
