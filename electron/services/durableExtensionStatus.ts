import type { CustomizationItem } from '../../src/lib/ipc'
import { classifyExtension, describeDurableExtension } from '../pi/durable/extensionCompat'

/**
 * Annotate a discovered extension item with what actually runs on the durable runtime.
 *
 * Kept out of `customizations.ts` so discovery stays within the 300-LOC cap.
 */
export function applyDurableExtensionStatus(item: CustomizationItem): CustomizationItem {
  if (item.type !== 'extensions' || !item.path) return item
  const compat = classifyExtension(item.path, { scope: item.scope })
  const described = describeDurableExtension(compat, item.scope)
  const warning = described.warning
    ? item.warning
      ? `${item.warning} ${described.warning}`
      : described.warning
    : item.warning
  return {
    ...item,
    enabled: described.status === 'inactive' ? false : item.enabled,
    durableStatus: described.status,
    warning,
  }
}
