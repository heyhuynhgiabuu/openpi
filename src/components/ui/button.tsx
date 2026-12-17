/**
 * button.tsx — reusable Button primitive built on @kobalte/core Button.
 *
 * Uses OpenPi semantic design tokens (Tailwind CSS v4 @theme) so dark/light
 * schemes and custom Pi themes stay consistent without hardcoded utility colors.
 */

import { Button as KButton, type ButtonRootProps } from '@kobalte/core/button'
import type { OverrideProps } from '@kobalte/core/polymorphic'
import { cva, type VariantProps } from 'class-variance-authority'
import type { JSX } from '@solidjs/web'
import type { Component } from 'solid-js'
import { omit } from 'solid-js'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex cursor-pointer items-center justify-center rounded-[var(--r-md)] font-medium transition-colors duration-[var(--duration-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-[var(--primary)] text-[var(--on-primary)] hover:bg-[var(--primary-active)]',
        secondary:
          'border border-[var(--hairline-strong)] bg-[var(--surface-raised)] text-[var(--ink-soft)] hover:bg-[var(--surface-card)] hover:text-[var(--ink)]',
        outline:
          'border border-[var(--hairline-strong)] bg-transparent text-[var(--ink)] hover:bg-[var(--surface-soft)]',
        ghost:
          'bg-transparent text-[var(--ink-soft)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]',
        danger:
          'border border-[var(--error-line)] bg-[var(--error-soft)] text-[var(--danger)] hover:brightness-110',
      },
      size: {
        default: 'gap-2 px-3.5 py-1.5 text-sm',
        sm: 'h-7 gap-1.5 rounded-[var(--r-sm)] px-2.5 text-xs',
        icon: 'h-7 w-7 rounded-[var(--r-sm)] p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
)

export type ButtonProps = OverrideProps<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  ButtonRootProps<'button'>
> &
  VariantProps<typeof buttonVariants>

export const Button: Component<ButtonProps> = (props) => {
  const others = omit(props, 'class', 'variant', 'size')
  return (
    <KButton
      class={cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)}
      {...others}
    />
  )
}

export { buttonVariants }
