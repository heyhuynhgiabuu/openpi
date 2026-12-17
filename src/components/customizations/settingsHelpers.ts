import type { PiSettings } from '../../lib/ipc'

export function getNestedValue(obj: PiSettings, key: string): unknown {
  const parts = key.split('.')
  let cur: unknown = obj
  for (const p of parts) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[p]
  }
  return cur
}

export function hasNestedKey(obj: PiSettings, key: string): boolean {
  const parts = key.split('.')
  let cur: unknown = obj
  for (const p of parts) {
    if (cur === null || typeof cur !== 'object') return false
    if (!Object.hasOwn(cur as object, p)) return false
    cur = (cur as Record<string, unknown>)[p]
  }
  return true
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function setNestedValue(obj: PiSettings, key: string, value: unknown): PiSettings {
  const parts = key.split('.')
  if (parts.some((p) => UNSAFE_KEYS.has(p))) return obj
  if (parts.length === 1) return { ...obj, [key]: value }
  const [first, ...rest] = parts
  const child = (obj[first] as PiSettings) ?? {}
  return { ...obj, [first]: setNestedValue(child, rest.join('.'), value) }
}

export function deleteNestedValue(obj: PiSettings, key: string): PiSettings {
  const parts = key.split('.')
  if (parts.length === 1) {
    const next = { ...obj }
    delete next[key]
    return next
  }
  const [first, ...rest] = parts
  const child = (obj[first] as PiSettings) ?? {}
  const next = deleteNestedValue(child, rest.join('.'))
  if (Object.keys(next).length === 0) {
    const remaining = { ...obj }
    delete remaining[first]
    return remaining
  }
  return { ...obj, [first]: next }
}

/**
 * Apply a settings-pane edit. An emptied string-array means "back to the Pi
 * default", not an explicit empty list — critical for defaultTools where []
 * disables ALL built-in tools while an absent key keeps read/bash/edit/write.
 */
export function applySettingValue(obj: PiSettings, key: string, value: unknown): PiSettings {
  if (Array.isArray(value) && value.length === 0) return deleteNestedValue(obj, key)
  return setNestedValue(obj, key, value)
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Write a preset override under `subagents.presetModels[presetKey]` without dot-splitting. */
export function setSubagentPresetModel(
  prev: PiSettings,
  presetKey: string,
  value: unknown
): PiSettings {
  if (!presetKey || UNSAFE_KEYS.has(presetKey)) return prev
  const sub = { ...(asPlainRecord(prev.subagents) ?? {}) }
  const presetModels = { ...(asPlainRecord(sub.presetModels) ?? {}) }
  presetModels[presetKey] = value
  sub.presetModels = presetModels
  return { ...prev, subagents: sub }
}

/** Delete `subagents.presetModels[presetKey]` without dot-splitting, pruning empty maps. */
export function clearSubagentPresetModel(prev: PiSettings, presetKey: string): PiSettings {
  if (!presetKey || UNSAFE_KEYS.has(presetKey)) return prev
  const rawSub = asPlainRecord(prev.subagents)
  const rawMap = asPlainRecord(rawSub?.presetModels)
  if (!rawSub || !rawMap || !Object.hasOwn(rawMap, presetKey)) return prev
  const presetModels = { ...rawMap }
  delete presetModels[presetKey]
  const sub = { ...rawSub }
  if (Object.keys(presetModels).length === 0) delete sub.presetModels
  else sub.presetModels = presetModels
  const next = { ...prev }
  if (Object.keys(sub).length === 0) delete next.subagents
  else next.subagents = sub
  return next
}

export type BaseField = {
  key: string
  label: string
  description: string
  default?: unknown
}
export type BoolField = BaseField & { type: 'boolean' }
export type StrField = BaseField & { type: 'string'; placeholder?: string }
export type NumField = BaseField & {
  type: 'number'
  min?: number
  max?: number
  step?: number
}
export type SelField = BaseField & { type: 'select'; options: string[] }
export type ArrField = BaseField & { type: 'string-array'; placeholder?: string }

/** One option of a `choice` field. `value` keeps its persisted type (boolean or string). */
export interface ChoiceOption {
  value: boolean | string
  label: string
  help: string
}
export interface ChoiceField extends BaseField {
  type: 'choice'
  options: readonly ChoiceOption[]
}

export type SettingField = BoolField | StrField | NumField | SelField | ArrField | ChoiceField

/** Position of the option whose persisted value is `value` (strict equality), or -1. */
export function choiceIndex(options: readonly ChoiceOption[], value: unknown): number {
  return options.findIndex((option) => option.value === value)
}

/**
 * Option shown and applied for a stored value. Unknown or missing values resolve
 * to the field default, matching how Pi reads quietStartup.
 */
export function effectiveChoiceIndex(field: ChoiceField, value: unknown): number {
  const exact = choiceIndex(field.options, value)
  return exact >= 0 ? exact : choiceIndex(field.options, field.default)
}

export interface SettingSection {
  id: string
  label: string
  fields: SettingField[]
}
