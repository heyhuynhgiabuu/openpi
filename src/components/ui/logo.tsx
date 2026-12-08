import type { Component } from 'solid-js'

export interface OpenPiLogoProps {
  class?: string
  'aria-hidden'?: boolean | 'true' | 'false'
  'aria-label'?: string
}

/** Inline OpenPi mark using `currentColor` so it adapts to Light, Dark, and custom Pi themes. */
export const OpenPiLogo: Component<OpenPiLogoProps> = (props) => {
  const ariaHidden = (): 'true' | 'false' | undefined => {
    const val = props['aria-hidden']
    if (val === true || val === 'true') return 'true'
    if (val === false || val === 'false') return 'false'
    return undefined
  }

  return (
    <svg
      class={props.class}
      viewBox="0 0 800 400"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={ariaHidden()}
      aria-label={props['aria-label']}
    >
      <path
        fill-rule="evenodd"
        clip-rule="evenodd"
        d="M800 200H700V300H600V400H500V0H800V200ZM600 200H700V100H600V200Z"
        fill="currentColor"
      />
      <path
        d="M300 100H100V300H300V100H400V300H300V400H100V300H0V100H100V0H300V100Z"
        fill="currentColor"
      />
    </svg>
  )
}
