import type { Component } from 'solid-js'

export interface CocaLogoProps {
  class?: string
  'aria-hidden'?: boolean | 'true' | 'false'
  'aria-label'?: string
}

export type OpenPiLogoProps = CocaLogoProps

/** Inline Coca mark using `currentColor` so it adapts to Light, Dark, and custom Pi themes. */
export const CocaLogo: Component<CocaLogoProps> = (props) => {
  const ariaHidden = (): 'true' | 'false' | undefined => {
    const val = props['aria-hidden']
    if (val === true || val === 'true') return 'true'
    if (val === false || val === 'false') return 'false'
    return undefined
  }

  return (
    <svg
      class={props.class}
      viewBox="0 0 400 400"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={ariaHidden()}
      aria-label={props['aria-label']}
    >
      <rect x="100" y="0" width="300" height="100" fill="currentColor" />
      <rect x="0" y="100" width="100" height="200" fill="currentColor" />
      <rect x="100" y="300" width="300" height="100" fill="currentColor" />
    </svg>
  )
}

export const OpenPiLogo = CocaLogo
