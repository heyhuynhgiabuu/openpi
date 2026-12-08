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
  'inline-flex items-center justify-center gap-2 rounded-[var(--r-md)] text-sm font-medium transition-colors duration-[var(--duration-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default:
          'bg-[var(--primary)] px-3.5 py-1.5 text-[var(--on-primary)] hover:bg-[var(--primary-active)]',
        secondary:
          'border border-[var(--hairline)] bg-[var(--surface-soft)] px-3.5 py-1.5 text-[var(--ink)] hover:bg-[var(--surface-card)]',
        outline:
          'border border-[var(--hairline-strong)] bg-transparent px-3.5 py-1.5 text-[var(--ink)] hover:bg-[var(--surface-soft)]',
        ghost:
          'bg-transparent px-3 py-1.5 text-[var(--ink-soft)] hover:bg-[var(--surface-soft)] hover:text-[var(--ink)]',
        danger:
          'border border-[var(--error-line)] bg-[var(--error-soft)] px-3.5 py-1.5 text-[var(--danger)] hover:brightness-110',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
)

export type ButtonProps = OverrideProps<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  ButtonRootProps<'button'>
> &
  VariantProps<typeof buttonVariants>

export const Button: Component<ButtonProps> = (props) => {
  const others = omit(props, 'class', 'variant')
  return <KButton class={cn(buttonVariants({ variant: props.variant }), props.class)} {...others} />
}

export { buttonVariants }
