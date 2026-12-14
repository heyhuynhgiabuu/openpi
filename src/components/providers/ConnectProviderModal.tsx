import { createTrackedEffect, createMemo, createSignal, onSettled } from 'solid-js'
import type { AuthImportPreview, CustomProviderInfo, ProviderInfo } from '../../lib/ipc'
import { getProviderLabel } from '../../lib/providers'
import { takeProviderLoginIntent } from '../../lib/providerLoginIntent'
import { CustomProviderFormView } from './CustomProviderFormView'
import { ProviderListView } from './ProviderListView'
import {
  emptyForm,
  loginProvider,
  logoutProvider,
  removeCustomProvider,
  removeProviderKey,
  resolvePrompt,
  toCustomProviderPayload,
  visibleFormErrors,
} from './providerActions'
import {
  type FormErrors,
  type FormState,
  type HeaderRow,
  type LoginPhase,
  type ModelRow,
  POPULAR_PROVIDER_IDS,
  SUBSCRIPTION_PROVIDERS,
  type View,
  validateForm,
} from './providerHelpers'
import { handleProviderLoginEvent } from './providerLoginEvents'

type Props = {
  onClose: () => void
  onConnected: () => void
}

export function ConnectProviderModal(props: Props) {
  const [view, setView] = createSignal<View>('list')
  const [providers, setProviders] = createSignal<ProviderInfo[]>([])
  const [customProviders, setCustomProviders] = createSignal<CustomProviderInfo[]>([])
  const [authImportPreview, setAuthImportPreview] = createSignal<AuthImportPreview | null>(null)
  const [authImporting, setAuthImporting] = createSignal(false)
  const [authImportError, setAuthImportError] = createSignal<string | null>(null)
  const [search, setSearch] = createSignal('')
  const [expandedId, setExpandedId] = createSignal<string | null>(null)
  const [apiKeyInput, setApiKeyInput] = createSignal('')
  const [listSaving, setListSaving] = createSignal(false)
  const [listError, setListError] = createSignal<string | null>(null)
  const [loginPhase, setLoginPhase] = createSignal<LoginPhase>({ phase: 'idle' })
  const [promptInput, setPromptInput] = createSignal('')
  const [form, setForm] = createSignal<FormState>(emptyForm())
  const [formErrors, setFormErrors] = createSignal<FormErrors>({})
  const [formSaving, setFormSaving] = createSignal(false)
  const [touched, setTouched] = createSignal<Set<string>>(new Set<string>())
  let promptInputRef: HTMLInputElement | undefined
  let searchRef: HTMLInputElement | undefined

  const loadProviders = async () => {
    const [built, custom, preview] = await Promise.all([
      window.openpi.getProviders().catch(() => [] as ProviderInfo[]),
      window.openpi.getCustomProviders().catch(() => [] as CustomProviderInfo[]),
      window.openpi.previewAuthImport?.().catch(() => null) ?? Promise.resolve(null),
    ])
    setProviders(built)
    setCustomProviders(custom)
    setAuthImportPreview(preview)
  }

  const handleImportAuthJson = async () => {
    if (authImporting()) return
    setAuthImporting(true)
    setAuthImportError(null)
    try {
      await window.openpi.importAuthJson()
      await loadProviders()
      props.onConnected()
    } catch (error) {
      setAuthImportError(error instanceof Error ? error.message : String(error))
    } finally {
      setAuthImporting(false)
    }
  }

  onSettled(() => {
    void loadProviders()
    // Subscribe before any auto-start so early login events can't be missed.
    const unsub = window.openpi.onProviderLoginEvent((event) =>
      handleProviderLoginEvent({
        event,
        setLoginPhase,
        setPromptInput,
        focusPromptInput: () => promptInputRef?.focus(),
        onConnected: props.onConnected,
        loadProviders: () => void loadProviders(),
      })
    )
    const autoLogin = takeProviderLoginIntent()
    if (autoLogin !== null) void loginProvider(autoLogin, setLoginPhase)
    return () => unsub()
  })

  createTrackedEffect(() => {
    if (view() === 'list') setTimeout(() => searchRef?.focus(), 50)
  })

  const filtered = createMemo(() => {
    const q = search().toLowerCase()
    return providers().filter(
      (provider) =>
        !q ||
        getProviderLabel(provider.id).toLowerCase().includes(q) ||
        provider.id.toLowerCase().includes(q)
    )
  })
  const apiKeyProviders = createMemo(() =>
    filtered().filter(
      (provider) => provider.authMethods.includes('api_key') && provider.credentialType !== 'oauth'
    )
  )
  const popular = createMemo(() =>
    apiKeyProviders().filter((provider) => POPULAR_PROVIDER_IDS.has(provider.id))
  )
  const other = createMemo(() =>
    apiKeyProviders().filter((provider) => !POPULAR_PROVIDER_IDS.has(provider.id))
  )
  const visibleSubscriptions = createMemo(() => {
    const q = search().toLowerCase()
    return SUBSCRIPTION_PROVIDERS.filter((provider) => {
      const info = providers().find((candidate) => candidate.id === provider.id)
      if (!info?.authMethods.includes('oauth') || info.credentialType === 'api_key') return false
      return (
        !q ||
        provider.name.toLowerCase().includes(q) ||
        provider.provider.toLowerCase().includes(q) ||
        provider.id.toLowerCase().includes(q)
      )
    })
  })

  const openCustomForm = () => {
    setView('custom-form')
    resetForm()
  }
  const resetForm = () => {
    setForm(emptyForm())
    setFormErrors({})
    setTouched(new Set<string>())
  }
  const touch = (field: string) => setTouched((prev) => new Set(prev).add(field))
  const updateForm = (patch: Partial<FormState>) => {
    setForm((prev) => {
      const next = { ...prev, ...patch }
      const errors = validateForm(next)
      setFormErrors(visibleFormErrors(errors, touched(), patch, next.models.length))
      return next
    })
  }

  const addModel = () => updateForm({ models: [...form().models, { id: '', name: '' }] })
  const removeModel = (index: number) =>
    updateForm({ models: form().models.filter((_, current) => current !== index) })
  const updateModel = (index: number, patch: Partial<ModelRow>) => {
    updateForm({
      models: form().models.map((model, current) =>
        current === index ? { ...model, ...patch } : model
      ),
    })
    touch(`model_${index}`)
  }
  const addHeader = () => updateForm({ headers: [...form().headers, { key: '', value: '' }] })
  const removeHeader = (index: number) =>
    updateForm({ headers: form().headers.filter((_, current) => current !== index) })
  const updateHeader = (index: number, patch: Partial<HeaderRow>) => {
    updateForm({
      headers: form().headers.map((header, current) =>
        current === index ? { ...header, ...patch } : header
      ),
    })
  }

  const handleSaveKey = async (provider: ProviderInfo) => {
    if (!apiKeyInput().trim()) return
    setListSaving(true)
    setListError(null)
    try {
      await window.openpi.setProviderKey(provider.id, apiKeyInput().trim())
      setExpandedId(null)
      setApiKeyInput('')
      props.onConnected()
      await loadProviders()
    } catch (error) {
      setListError(error instanceof Error ? error.message : 'Failed to save key')
    } finally {
      setListSaving(false)
    }
  }

  const handleSubmitCustomProvider = async () => {
    const allFields = new Set([
      'providerId',
      'baseUrl',
      'models',
      ...form().models.map((_, index) => `model_${index}`),
    ])
    setTouched(allFields)
    const errors = validateForm(form())
    setFormErrors(errors)
    if (Object.keys(errors).length > 0) return

    setFormSaving(true)
    try {
      await window.openpi.addCustomProvider(toCustomProviderPayload(form()))
      await loadProviders()
      props.onConnected()
      setView('list')
      resetForm()
    } catch (error) {
      setFormErrors({ submit: error instanceof Error ? error.message : 'Failed to add provider' })
    } finally {
      setFormSaving(false)
    }
  }

  if (view() === 'list') {
    return (
      <ProviderListView
        providers={providers()}
        customProviders={customProviders()}
        visibleSubscriptions={visibleSubscriptions()}
        popular={popular()}
        other={other()}
        filtered={filtered()}
        search={search()}
        expandedId={expandedId()}
        apiKeyInput={apiKeyInput()}
        listError={listError()}
        listSaving={listSaving()}
        loginPhase={loginPhase()}
        promptInput={promptInput()}
        onClose={props.onClose}
        onSearch={setSearch}
        onSearchRef={(element) => {
          searchRef = element
        }}
        onPromptRef={(element) => {
          promptInputRef = element
        }}
        onPromptInput={setPromptInput}
        onAddCustom={openCustomForm}
        onToggleExpanded={(providerId) => {
          setExpandedId(expandedId() === providerId ? null : providerId)
          setApiKeyInput('')
          setListError(null)
        }}
        onApiKeyInput={setApiKeyInput}
        onCancelKey={() => {
          setExpandedId(null)
          setApiKeyInput('')
        }}
        onSaveKey={(provider) => void handleSaveKey(provider)}
        onRemoveKey={(providerId) =>
          void removeProviderKey(providerId, props.onConnected, loadProviders)
        }
        onRemoveCustom={(providerId) => void removeCustomProvider(providerId, loadProviders)}
        onSubscriptionLogin={(providerId) => void loginProvider(providerId, setLoginPhase)}
        onSubscriptionLogout={(providerId) =>
          void logoutProvider(providerId, props.onConnected, loadProviders)
        }
        onResolvePrompt={(providerId) =>
          void resolvePrompt(providerId, promptInput(), setPromptInput)
        }
        onSelectOption={(providerId, optionId) =>
          void window.openpi.resolveProviderPrompt(providerId, optionId)
        }
        onDismissLoginError={() => setLoginPhase({ phase: 'idle' })}
        authImportPreview={authImportPreview()}
        authImporting={authImporting()}
        authImportError={authImportError()}
        onImportAuthJson={() => void handleImportAuthJson()}
      />
    )
  }

  return (
    <CustomProviderFormView
      form={form()}
      formErrors={formErrors()}
      formSaving={formSaving()}
      onClose={props.onClose}
      onBack={() => setView('list')}
      onUpdateForm={updateForm}
      onTouch={touch}
      onAddModel={addModel}
      onRemoveModel={removeModel}
      onUpdateModel={updateModel}
      onAddHeader={addHeader}
      onRemoveHeader={removeHeader}
      onUpdateHeader={updateHeader}
      onSubmit={() => void handleSubmitCustomProvider()}
    />
  )
}
