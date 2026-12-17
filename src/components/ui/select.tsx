import { Select as KSelect } from '@kobalte/core/select'
import { Check, ChevronDown } from '@/lib/icons'
import { cn } from '@/lib/utils'

export interface SelectOption<T extends string = string> {
  value: T
  label: string
}

export interface SelectProps<T extends string = string> {
  value: T
  options: readonly SelectOption<T>[]
  onChange: (value: T) => void
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  class?: string
}

/** Kobalte Select wrapper using OpenPi semantic hairline tokens (single Wave 4A seam). */
export function Select<T extends string = string>(props: SelectProps<T>) {
  const selected = () => props.options.find((opt) => opt.value === props.value)

  return (
    <KSelect<SelectOption<T>>
      value={selected()}
      onChange={(next) => {
        if (next) props.onChange(next.value)
      }}
      options={[...props.options]}
      optionValue="value"
      optionTextValue="label"
      disabled={props.disabled}
      placeholder={props.placeholder}
      itemComponent={(itemProps) => (
        <KSelect.Item
          item={itemProps.item}
          class="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--r-sm)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none data-[highlighted]:bg-[var(--surface-raised)]"
        >
          <KSelect.ItemLabel>{itemProps.item.rawValue.label}</KSelect.ItemLabel>
          <KSelect.ItemIndicator>
            <Check size={12} />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      <KSelect.Trigger
        aria-label={props.ariaLabel}
        class={cn(
          'inline-flex h-7 cursor-pointer items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2.5 text-xs text-[var(--ink-soft)] transition-colors hover:text-[var(--ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50',
          props.class
        )}
      >
        <KSelect.Value<SelectOption<T>>>{(state) => state.selectedOption().label}</KSelect.Value>
        <KSelect.Icon class="text-[var(--mute)]">
          <ChevronDown size={12} />
        </KSelect.Icon>
      </KSelect.Trigger>
      <KSelect.Portal>
        <KSelect.Content class="z-[1100] min-w-[8rem] rounded-[var(--r-md)] border border-[var(--hairline-strong)] bg-[var(--surface-card)] p-1 shadow-[var(--shadow-menu)]">
          <KSelect.Listbox class="max-h-60 overflow-auto outline-none" />
        </KSelect.Content>
      </KSelect.Portal>
    </KSelect>
  )
}
