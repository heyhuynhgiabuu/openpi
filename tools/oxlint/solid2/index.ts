import { eslintCompatPlugin } from '@oxlint/plugins'
import { noLogicalJsxComponentPropRule } from './jsxPropRule.ts'
import {
  noDestructuredPropsRule,
  noEffectSelfWriteRule,
  noPrimitiveOrFlushInEffectRule,
  noReactiveWriteInCleanupRule,
  noUnhandledEffectPromiseRule,
} from './rules.ts'

/** Repo-local SolidJS 2.0 guardrails preventing dev-mode reactivity halts and stuck effects. */
const solid2Plugin = eslintCompatPlugin({
  meta: { name: 'solid2' },
  rules: {
    'no-reactive-write-in-cleanup': noReactiveWriteInCleanupRule,
    'no-effect-self-write': noEffectSelfWriteRule,
    'no-unhandled-effect-promise': noUnhandledEffectPromiseRule,
    'no-destructured-props': noDestructuredPropsRule,
    'no-primitive-or-flush-in-effect': noPrimitiveOrFlushInEffectRule,
    'no-logical-jsx-component-prop': noLogicalJsxComponentPropRule,
  },
})

export default solid2Plugin
