import { defineRule, type ESTree } from '@oxlint/plugins'
import {
  calleeName,
  collectSignalPairsForScope,
  containsJsx,
  getFunctionBody,
  isFunctionNode,
  memberChainText,
  walkAst,
} from './astHelpers.ts'

const SETTER_RE = /^set[A-Z]/
const PROPS_CALLBACK_RE = /^props(?:\.[a-zA-Z0-9_$]+)*\.on[A-Z]/
const PASCAL_CASE_RE = /^[A-Z][a-zA-Z0-9]*$/
const FORBIDDEN_IN_EFFECT = new Set([
  'flush',
  'createSignal',
  'createMemo',
  'createEffect',
  'createTrackedEffect',
])

/** Rule 1: Ban synchronous signal writes or reactive prop callbacks inside `onCleanup`. */
export const noReactiveWriteInCleanupRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow reactive signal writes or props.on* callbacks synchronously inside onCleanup (throws REACTIVE_WRITE_IN_OWNED_SCOPE in Solid 2.0 dev mode).',
    },
    messages: {
      reactiveWriteInCleanup:
        'Do not call `{{name}}()` inside `onCleanup`; reactive writes during disposal throw `REACTIVE_WRITE_IN_OWNED_SCOPE` and halt Solid 2.0 reactivity in dev mode.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (calleeName(node.callee) !== 'onCleanup') return
        const body = getFunctionBody(node.arguments[0])
        if (!body) return
        const { setterToGetter } = collectSignalPairsForScope(node)
        walkAst(
          body,
          (inner) => {
            if (inner.type !== 'CallExpression') return
            const direct = calleeName(inner.callee)
            if (direct && (setterToGetter.has(direct) || SETTER_RE.test(direct))) {
              context.report({
                node: inner,
                messageId: 'reactiveWriteInCleanup',
                data: { name: direct },
              })
              return
            }
            const chain = memberChainText(inner.callee)
            if (chain && PROPS_CALLBACK_RE.test(chain)) {
              context.report({
                node: inner,
                messageId: 'reactiveWriteInCleanup',
                data: { name: chain },
              })
            }
          },
          { stopAtFunctions: true }
        )
      },
    }
  },
})

/** Rule 2: Ban synchronously reading and writing the same signal inside `createTrackedEffect`. */
export const noEffectSelfWriteRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow synchronously reading a signal and calling its setter in the same createTrackedEffect without untrack().',
    },
    messages: {
      selfWrite:
        '`createTrackedEffect` reads `{{getter}}()` and calls `{{setter}}()` synchronously without `untrack()`. Wrap the read in `untrack({{getter}})` to prevent self-triggering loops.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (calleeName(node.callee) !== 'createTrackedEffect') return
        const body = getFunctionBody(node.arguments[0])
        if (!body) return
        const { getterToSetter, setterToGetter } = collectSignalPairsForScope(node)
        const reads = new Set<string>()
        const writes = new Set<string>()
        walkAst(
          body,
          (inner) => {
            if (inner.type !== 'CallExpression') return
            const name = calleeName(inner.callee)
            if (!name) return
            if (getterToSetter.has(name)) reads.add(name)
            const owner = setterToGetter.get(name)
            if (owner) writes.add(owner)
          },
          { stopAtFunctions: true, skipUntrack: true }
        )
        for (const getter of reads) {
          if (writes.has(getter)) {
            context.report({
              node,
              messageId: 'selfWrite',
              data: { getter, setter: getterToSetter.get(getter) ?? '' },
            })
          }
        }
      },
    }
  },
})

function hasDownstreamRejectionHandler(callNode: ESTree.CallExpression): boolean {
  let current: ESTree.Node = callNode
  while (
    current.parent?.type === 'MemberExpression' &&
    current.parent.object === current &&
    current.parent.property.type === 'Identifier' &&
    current.parent.parent?.type === 'CallExpression' &&
    current.parent.parent.callee === current.parent
  ) {
    const method = current.parent.property.name
    const outerCall = current.parent.parent
    if (method === 'catch') return true
    if (method === 'then' && outerCall.arguments.length >= 2) return true
    if (method !== 'then' && method !== 'finally') return false
    current = outerCall
  }
  return false
}

/** Rule 3: Require `.catch()` or 2-arg `.then(ok, err)` on `.then()` chains that write signals inside effects. */
export const noUnhandledEffectPromiseRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require .catch() or a rejection handler on promise .then() chains that update signals inside Solid effects.',
    },
    messages: {
      unhandledPromise:
        'Promise `.then(...)` updating reactive state inside an effect must handle rejections with `.catch(...)` so loading states cannot hang forever.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const effectName = calleeName(node.callee)
        if (effectName !== 'createTrackedEffect' && effectName !== 'createEffect') return
        const body = getFunctionBody(
          effectName === 'createEffect' ? node.arguments[1] : node.arguments[0]
        )
        if (!body) return
        const { setterToGetter } = collectSignalPairsForScope(node)
        walkAst(body, (inner) => {
          if (inner.type !== 'CallExpression') return
          if (inner.callee.type !== 'MemberExpression') return
          if (
            inner.callee.property.type !== 'Identifier' ||
            inner.callee.property.name !== 'then'
          ) {
            return
          }
          if (inner.arguments.length >= 2) return
          if (hasDownstreamRejectionHandler(inner)) return
          let writesSignal = false
          walkAst(inner, (sub) => {
            if (sub.type !== 'CallExpression') return
            const name = calleeName(sub.callee)
            if (name && (setterToGetter.has(name) || SETTER_RE.test(name))) writesSignal = true
          })
          if (writesSignal) {
            context.report({ node: inner, messageId: 'unhandledPromise' })
          }
        })
      },
    }
  },
})

/** Rule 4: Ban destructuring the props parameter of PascalCase JSX components. */
export const noDestructuredPropsRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow destructuring the props parameter in SolidJS components (breaks reactivity).',
    },
    messages: {
      destructuredProps:
        'Do not destructure `props` in Solid component `{{name}}`; access `props.x` inside JSX, memos, or effects to preserve reactivity.',
    },
  },
  createOnce(context) {
    const checkComponent = (
      name: string,
      fnNode:
        | ESTree.ArrowFunctionExpression
        | ESTree.FunctionExpression
        | ESTree.FunctionDeclaration,
      reportNode: ESTree.Node
    ) => {
      if (!PASCAL_CASE_RE.test(name)) return
      if (fnNode.params[0]?.type !== 'ObjectPattern') return
      if (!containsJsx(fnNode.body)) return
      context.report({ node: reportNode, messageId: 'destructuredProps', data: { name } })
    }
    return {
      FunctionDeclaration(node) {
        if (node.id?.type === 'Identifier') checkComponent(node.id.name, node, node)
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && node.init && isFunctionNode(node.init)) {
          checkComponent(node.id.name, node.init, node)
        }
      },
    }
  },
})

/** Rule 5: Ban `flush()` and reactive primitive creation synchronously inside effect callbacks. */
export const noPrimitiveOrFlushInEffectRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow calling flush() or creating Solid reactive primitives synchronously inside an effect callback.',
    },
    messages: {
      forbiddenInEffect:
        'Do not call `{{name}}()` inside `{{effect}}`; Solid 2.0 rejects primitives and `flush()` inside effect callbacks.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const effectName = calleeName(node.callee)
        if (effectName !== 'createTrackedEffect' && effectName !== 'createEffect') return
        const body = getFunctionBody(
          effectName === 'createEffect' ? node.arguments[1] : node.arguments[0]
        )
        if (!body) return
        walkAst(
          body,
          (inner) => {
            if (inner.type !== 'CallExpression') return
            const name = calleeName(inner.callee)
            if (name && FORBIDDEN_IN_EFFECT.has(name)) {
              context.report({
                node: inner,
                messageId: 'forbiddenInEffect',
                data: { name, effect: effectName },
              })
            }
          },
          { stopAtFunctions: true }
        )
      },
    }
  },
})
