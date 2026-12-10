import { defineRule, type ESTree } from '@oxlint/plugins'
import { walkAst } from './astHelpers.ts'

const SOLID_BUILTIN_COMPONENTS = new Set([
  'Show',
  'For',
  'Switch',
  'Match',
  'Index',
  'ErrorBoundary',
  'Errored',
  'Loading',
  'Portal',
  'Dynamic',
  'Suspense',
  'SuspenseList',
])
const PASCAL_CASE_RE = /^[A-Z]/
const EVENT_PROP_RE = /^on[A-Z]/

function hasReactiveRead(expr: ESTree.Node): boolean {
  let reactive = false
  walkAst(
    expr,
    (node) => {
      if (node.type === 'CallExpression') {
        reactive = true
      } else if (
        node.type === 'MemberExpression' &&
        node.object.type === 'Identifier' &&
        node.object.name === 'props'
      ) {
        reactive = true
      }
    },
    { stopAtFunctions: true }
  )
  return reactive
}

/**
 * Rule 6: Ban reactive `&&`, `||`, or `?:` expressions directly on custom component JSX props.
 *
 * SolidJS 2.0's JSX compiler wraps these expressions in a lazy `memo(...)` inside the prop getter.
 * When the child component reads that prop for the first time inside `createTrackedEffect` or
 * `onSettled`, Solid 2.0 dev mode throws `PRIMITIVE_IN_FORBIDDEN_SCOPE` and halts all reactivity.
 */
export const noLogicalJsxComponentPropRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow reactive logical (&& / ||) or ternary (?:) expressions directly on custom Solid component JSX props; hoist into createMemo() instead.',
    },
    messages: {
      logicalJsxProp:
        'Hoist reactive `{{prop}}` on `<{{component}}>` into `createMemo(() => ...)`. Solid 2.0 compiles inline `&&`/`||`/`?:` props into lazy `memo()` getters that throw `PRIMITIVE_IN_FORBIDDEN_SCOPE` when first read inside an effect.',
    },
  },
  createOnce(context) {
    return {
      JSXOpeningElement(opening) {
        if (opening.name.type !== 'JSXIdentifier') return
        const component = opening.name.name
        if (!PASCAL_CASE_RE.test(component) || SOLID_BUILTIN_COMPONENTS.has(component)) return
        for (const attr of opening.attributes) {
          if (attr.type !== 'JSXAttribute') continue
          if (attr.name.type !== 'JSXIdentifier') continue
          const prop = attr.name.name
          if (EVENT_PROP_RE.test(prop)) continue
          if (attr.value?.type !== 'JSXExpressionContainer') continue
          const expr = attr.value.expression
          if (
            (expr.type === 'LogicalExpression' &&
              (expr.operator === '&&' || expr.operator === '||')) ||
            expr.type === 'ConditionalExpression'
          ) {
            if (hasReactiveRead(expr)) {
              context.report({
                node: attr,
                messageId: 'logicalJsxProp',
                data: { prop, component },
              })
            }
          }
        }
      },
    }
  },
})
