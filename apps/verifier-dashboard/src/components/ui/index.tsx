import type { ComponentProps, HTMLAttributes } from 'react'
import { Badge as BoardBadge } from '@/components/base/badges/badge'
import { Chip } from '@/components/base/badges/chip'
import { Button as BoardButton } from '@/components/base/buttons/button'
import { Divider } from '@/components/base/divider/divider'
import { Input as BoardInput } from '@/components/base/input/input'
import { Spinner } from '@/components/base/spinner/spinner'
import { cx } from '@/utils/cx'

type ButtonVariant = 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive'
type ButtonSize = 'default' | 'sm' | 'lg' | 'icon' | 'xs'

const buttonVariants: Record<ButtonVariant, 'primary' | 'secondary' | 'ghost' | 'danger'> = {
  default: 'primary',
  secondary: 'secondary',
  outline: 'secondary',
  ghost: 'ghost',
  destructive: 'danger',
}

const buttonSizes: Record<ButtonSize, 'medium' | 'small' | 'xs'> = {
  default: 'medium',
  sm: 'small',
  lg: 'medium',
  icon: 'small',
  xs: 'xs',
}

type ButtonProps = Omit<ComponentProps<typeof BoardButton>, 'variant' | 'size'> & {
  variant?: ButtonVariant
  size?: ButtonSize
}

export function Button({
  variant = 'default',
  size = 'default',
  ...props
}: ButtonProps) {
  return <BoardButton variant={buttonVariants[variant]} size={buttonSizes[size]} {...props} />
}

type InputProps = Omit<ComponentProps<typeof BoardInput>, 'isRequired' | 'isDisabled' | 'isReadOnly'> & {
  required?: boolean
  disabled?: boolean
  readOnly?: boolean
}

export function Input({ required, disabled, readOnly, ...props }: InputProps) {
  const ariaLabel = props.label
    ? undefined
    : props['aria-label'] ?? props.id ?? props.name ?? props.placeholder
  return (
    <BoardInput
      aria-label={ariaLabel}
      isRequired={required}
      isDisabled={disabled}
      isReadOnly={readOnly}
      {...props}
    />
  )
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <section
      className={cx(
        'rounded-3xl border border-border-button-default bg-background-primary-default text-text-primary shadow-xs',
        className,
      )}
      {...props}
    />
  )
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('flex flex-col gap-1.5 p-6', className)} {...props} />
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('text-headline-semibold', className)} {...props} />
}

export function CardDescription({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('text-body-regular text-text-secondary', className)} {...props} />
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('p-6 pt-0', className)} {...props} />
}

type BadgeVariant = 'default' | 'secondary' | 'success' | 'warning' | 'destructive' | 'info' | 'outline'

const badgeStyles: Record<BadgeVariant, string> = {
  default: 'bg-status-blue-background text-status-blue-text',
  secondary: 'bg-background-secondary-default text-text-secondary',
  success: 'bg-status-lime-background text-status-lime-text',
  warning: 'bg-status-yellow-background text-status-yellow-text',
  destructive: 'bg-status-rose-background text-status-rose-text',
  info: 'bg-status-cyan-background text-status-cyan-text',
  outline: 'border border-border-button-default bg-background-primary-default text-text-primary',
}

export function Badge({
  variant = 'default',
  className,
  ...props
}: Omit<HTMLAttributes<HTMLSpanElement>, 'color'> & { variant?: BadgeVariant }) {
  return <Chip variant="caption" className={cx(badgeStyles[variant], className)} {...props} />
}

export { BoardBadge as Counter, Spinner }
export { Checkbox } from '@/components/base/checkbox/checkbox'
export {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableCell,
  TableColumn as TableHead,
} from '@/components/base/table/table'
export { Divider as Separator }
