import { createTrackedEffect, createMemo, createSignal, onSettled } from 'solid-js'
import type { AuthImportPreview, CustomProviderInfo, ProviderInfo } from '../../lib/ipc'
import { getProviderLabel } from '../../lib/providers'
import { takeProviderLoginIntent } from '../../lib/providerLoginIntent'
import { CustomProviderFormView } from './CustomProviderFormView'
import { ProviderListView } from './ProviderListView'
import {
  cancelLoginProvider,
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
  let hasActiveLogin = false
  let loginAttemptId = 0
  const startLogin = (providerId: string) => {
    const attemptId = ++loginAttemptId
    hasActiveLogin = true
    void loginProvider(providerId, setLoginPhase, () => attemptId === loginAttemptId).then((ok) => {
      if (!ok && attemptId === loginAttemptId) hasActiveLogin = false
    })
  }
  const cancelLogin = (providerId: string) => {
    loginAttemptId += 1
    hasActiveLogin = false
    cancelLoginProvider(providerId, setLoginPhase, setPromptInput)
  }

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
    const unsub = window.openpi.onProviderLoginEvent((event) => {
      if (event.type === 'success' || event.type === 'error') hasActiveLogin = false
      handleProviderLoginEvent({
        event,
        setLoginPhase,
        setPromptInput,
        focusPromptInput: () => promptInputRef?.focus(),
        onConnected: props.onConnected,
        loadProviders: () => void loadProviders(),
      })
    })
    const autoLogin = takeProviderLoginIntent()
    if (autoLogin !== null) startLogin(autoLogin)
    return () => {
      unsub()
      if (hasActiveLogin) void window.openpi.cancelProviderLogin?.().catch(() => undefined)
    }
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
      setFormErrors(visibleFormErrors(validateForm(next), touched(), patch, next.models.length))
      return next
    })
  }
  const addModel = () => updateForm({ models: [...form().models, { id: '', name: '' }] })
  const removeModel = (i: number) =>
    updateForm({ models: form().models.filter((_, idx) => idx !== i) })
  const updateModel = (i: number, patch: Partial<ModelRow>) => {
    updateForm({ models: form().models.map((m, idx) => (idx === i ? { ...m, ...patch } : m)) })
    touch(`model_${i}`)
  }
  const addHeader = () => updateForm({ headers: [...form().headers, { key: '', value: '' }] })
  const removeHeader = (i: number) =>
    updateForm({ headers: form().headers.filter((_, idx) => idx !== i) })
  const updateHeader = (i: number, patch: Partial<HeaderRow>) =>
    updateForm({ headers: form().headers.map((h, idx) => (idx === i ? { ...h, ...patch } : h)) })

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
        onSearchRef={(el) => (searchRef = el)}
        onPromptRef={(el) => (promptInputRef = el)}
        onPromptInput={setPromptInput}
        onAddCustom={openCustomForm}
        onToggleExpanded={(id) => {
          setExpandedId(expandedId() === id ? null : id)
          setApiKeyInput('')
          setListError(null)
        }}
        onApiKeyInput={setApiKeyInput}
        onCancelKey={() => {
          setExpandedId(null)
          setApiKeyInput('')
        }}
        onSaveKey={(p) => void handleSaveKey(p)}
        onRemoveKey={(id) => void removeProviderKey(id, props.onConnected, loadProviders)}
        onRemoveCustom={(id) => void removeCustomProvider(id, loadProviders)}
        onSubscriptionLogin={startLogin}
        onCancelLogin={cancelLogin}
        onSubscriptionLogout={(id) => void logoutProvider(id, props.onConnected, loadProviders)}
        onResolvePrompt={(id) => void resolvePrompt(id, promptInput(), setPromptInput)}
        onSelectOption={(id, opt) => void window.openpi.resolveProviderPrompt(id, opt)}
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
