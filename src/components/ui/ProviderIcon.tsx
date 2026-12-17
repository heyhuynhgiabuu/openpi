import { type Component, createUniqueId } from 'solid-js'

export interface ProviderIconProps {
  provider: string
  size?: number
  class?: string
}

type ProviderFamily =
  | 'anthropic'
  | 'google'
  | 'openai'
  | 'xai'
  | 'deepseek'
  | 'mistral'
  | 'github'
  | 'openrouter'
  | 'generic'

function resolveProviderFamily(provider: string): ProviderFamily {
  const p = provider.trim().toLowerCase()
  if (p === 'anthropic' || p.includes('claude')) return 'anthropic'
  if (p.startsWith('google') || p.includes('gemini')) return 'google'
  if (p.startsWith('openai') || p.startsWith('azure')) return 'openai'
  if (p === 'xai' || p.includes('grok')) return 'xai'
  if (p.includes('deepseek')) return 'deepseek'
  if (p.includes('mistral')) return 'mistral'
  if (p.includes('github') || p.includes('copilot')) return 'github'
  if (p.includes('openrouter')) return 'openrouter'
  return 'generic'
}

/**
 * Brand-colored inline SVG provider marks for model pickers (`xai` and `generic`
 * inherit theme ink via `currentColor`).
 */
export const ProviderIcon: Component<ProviderIconProps> = (props) => {
  const size = () => props.size ?? 13
  const family = () => resolveProviderFamily(props.provider)
  const geminiGradId = `openpi-gemini-${createUniqueId()}`
  const cls = () =>
    props.class ? `composer-provider-icon ${props.class}` : 'composer-provider-icon'

  return (
    <span class={cls()} data-provider={family()} aria-hidden="true">
      <svg
        width={size()}
        height={size()}
        viewBox="0 0 16 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {(() => {
          const f = family()
          switch (f) {
            case 'anthropic':
              return (
                <g stroke="#D97757" stroke-width="1.6" stroke-linecap="round">
                  <line x1="8" y1="2" x2="8" y2="14" />
                  <line x1="2" y1="8" x2="14" y2="8" />
                  <line x1="3.75" y1="3.75" x2="12.25" y2="12.25" />
                  <line x1="12.25" y1="3.75" x2="3.75" y2="12.25" />
                </g>
              )
            case 'google':
              return (
                <>
                  <defs>
                    <linearGradient
                      id={geminiGradId}
                      x1="1.5"
                      y1="1.5"
                      x2="14.5"
                      y2="14.5"
                      gradientUnits="userSpaceOnUse"
                    >
                      <stop offset="0%" stop-color="#4285F4" />
                      <stop offset="40%" stop-color="#7B7FF6" />
                      <stop offset="72%" stop-color="#B26CE5" />
                      <stop offset="100%" stop-color="#E06C75" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M8 1.5C8.55 5.15 10.85 7.45 14.5 8C10.85 8.55 8.55 10.85 8 14.5C7.45 10.85 5.15 8.55 1.5 8C5.15 7.45 7.45 5.15 8 1.5Z"
                    fill={`url(#${geminiGradId})`}
                  />
                </>
              )
            case 'openai':
              return (
                <g stroke="#10A37F" stroke-width="1.4" stroke-linejoin="round">
                  <circle cx="8" cy="8" r="5.5" />
                  <path d="M8 2.5L12.76 5.25V10.75L8 13.5L3.24 10.75V5.25L8 2.5Z" />
                  <circle cx="8" cy="8" r="1.6" fill="#10A37F" stroke="none" />
                </g>
              )
            case 'xai':
              return (
                <g stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                  <line x1="3" y1="3" x2="13" y2="13" />
                  <line x1="13" y1="3" x2="8.8" y2="7.2" />
                  <line x1="7.2" y1="8.8" x2="3" y2="13" />
                </g>
              )
            case 'deepseek':
              return (
                <path
                  d="M2.2 9.4C3.7 6.2 6.8 4.4 10.3 4.8C11.9 5 13.1 6.1 13.8 7.5C12.3 7.6 11.4 8.2 10.6 9.3C9.4 10.9 7.5 11.8 5.2 11.5C3.9 11.3 2.9 10.5 2.2 9.4Z"
                  stroke="#4D6BFE"
                  stroke-width="1.5"
                  stroke-linejoin="round"
                />
              )
            case 'mistral':
              return (
                <g>
                  <rect x="2" y="3" width="2.4" height="2.4" rx="0.4" fill="#FFD800" />
                  <rect x="11.6" y="3" width="2.4" height="2.4" rx="0.4" fill="#FFD800" />
                  <rect x="2" y="5.4" width="5.2" height="2.4" rx="0.4" fill="#FFAF00" />
                  <rect x="8.8" y="5.4" width="5.2" height="2.4" rx="0.4" fill="#FFAF00" />
                  <rect x="2" y="7.8" width="2.4" height="2.4" rx="0.4" fill="#FF8205" />
                  <rect x="6.8" y="7.8" width="2.4" height="2.4" rx="0.4" fill="#FA500F" />
                  <rect x="11.6" y="7.8" width="2.4" height="2.4" rx="0.4" fill="#FF8205" />
                  <rect x="2" y="10.2" width="2.4" height="2.6" rx="0.4" fill="#E10500" />
                  <rect x="11.6" y="10.2" width="2.4" height="2.6" rx="0.4" fill="#E10500" />
                </g>
              )
            case 'github':
              return (
                <path
                  d="M3.2 6.2C3.2 4.9 4.3 4 5.7 4H10.3C11.7 4 12.8 4.9 12.8 6.2V9.8C12.8 11.1 11.7 12 10.3 12H5.7C4.3 12 3.2 11.1 3.2 9.8V6.2ZM5.8 7.2V8.8M10.2 7.2V8.8"
                  stroke="#58A6FF"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
              )
            case 'openrouter':
              return (
                <g stroke="#6467F2" stroke-width="1.4" stroke-linecap="round">
                  <circle cx="3.5" cy="8" r="1.4" fill="#6467F2" stroke="none" />
                  <circle cx="12.5" cy="4.2" r="1.4" fill="#6467F2" stroke="none" />
                  <circle cx="12.5" cy="11.8" r="1.4" fill="#6467F2" stroke="none" />
                  <path d="M4.8 8H7.5L11.2 4.6M7.5 8L11.2 11.4" />
                </g>
              )
            case 'generic':
              return (
                <path
                  d="M8 2.5L13.5 8L8 13.5L2.5 8L8 2.5Z"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linejoin="round"
                />
              )
            default: {
              const _exhaustive: never = f
              return _exhaustive
            }
          }
        })()}
      </svg>
    </span>
  )
}
