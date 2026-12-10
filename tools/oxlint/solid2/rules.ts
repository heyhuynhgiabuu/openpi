import { defineRule } from '@oxlint/plugins'
import {
  type AstNode,
  calleeName,
  collectSignalPairs,
  containsJsx,
  getFunctionBody,
  isAstNode,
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
    let setterToGetter = new Map<string, string>()
    return {
      Program(node) {
        setterToGetter = collectSignalPairs(node as unknown as AstNode).setterToGetter
      },
      CallExpression(node) {
        const ast = node as unknown as AstNode
        if (calleeName(ast.callee) !== 'onCleanup') return
        const args = Array.isArray(ast.arguments) ? ast.arguments : []
        const body = getFunctionBody(args[0])
        if (!body) return
        walkAst(
          body,
          (inner) => {
            if (inner.type !== 'CallExpression') return
            const direct = calleeName(inner.callee)
            if (direct && (setterToGetter.has(direct) || SETTER_RE.test(direct))) {
              context.report({
                node: inner as unknown as typeof node,
                messageId: 'reactiveWriteInCleanup',
                data: { name: direct },
              })
              return
            }
            const chain = memberChainText(inner.callee)
            if (chain && PROPS_CALLBACK_RE.test(chain)) {
              context.report({
                node: inner as unknown as typeof node,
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
    let getterToSetter = new Map<string, string>()
    let setterToGetter = new Map<string, string>()
    return {
      Program(node) {
        const pairs = collectSignalPairs(node as unknown as AstNode)
        getterToSetter = pairs.getterToSetter
        setterToGetter = pairs.setterToGetter
      },
      CallExpression(node) {
        const ast = node as unknown as AstNode
        if (calleeName(ast.callee) !== 'createTrackedEffect') return
        const args = Array.isArray(ast.arguments) ? ast.arguments : []
        const body = getFunctionBody(args[0])
        if (!body) return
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

/** Rule 3: Require `.catch()` / `.finally()` on `.then()` chains that write signals inside effects. */
export const noUnhandledEffectPromiseRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require .catch() or .finally() on promise .then() chains that update signals inside Solid effects.',
    },
    messages: {
      unhandledPromise:
        'Promise `.then(...)` updating reactive state inside an effect must handle rejections with `.catch(...)` or `.finally(...)` so loading states cannot hang forever.',
    },
  },
  createOnce(context) {
    let setterToGetter = new Map<string, string>()
    return {
      Program(node) {
        setterToGetter = collectSignalPairs(node as unknown as AstNode).setterToGetter
      },
      CallExpression(node) {
        const ast = node as unknown as AstNode
        const effectName = calleeName(ast.callee)
        if (effectName !== 'createTrackedEffect' && effectName !== 'createEffect') return
        const args = Array.isArray(ast.arguments) ? ast.arguments : []
        const body = getFunctionBody(effectName === 'createEffect' ? args[1] : args[0])
        if (!body) return
        walkAst(body, (inner) => {
          if (inner.type !== 'CallExpression') return
          if (!isAstNode(inner.callee) || inner.callee.type !== 'MemberExpression') return
          const prop = inner.callee.property
          if (!isAstNode(prop) || prop.type !== 'Identifier' || prop.name !== 'then') return
          const thenArgs = Array.isArray(inner.arguments) ? inner.arguments : []
          if (thenArgs.length >= 2) return
          const parent = inner.parent
          if (
            isAstNode(parent) &&
            parent.type === 'MemberExpression' &&
            parent.object === inner &&
            isAstNode(parent.property) &&
            (parent.property.name === 'catch' ||
              parent.property.name === 'finally' ||
              parent.property.name === 'then')
          ) {
            return
          }
          let writesSignal = false
          walkAst(inner, (sub) => {
            if (sub.type !== 'CallExpression') return
            const name = calleeName(sub.callee)
            if (name && (setterToGetter.has(name) || SETTER_RE.test(name))) writesSignal = true
          })
          if (writesSignal) {
            context.report({
              node: inner as unknown as typeof node,
              messageId: 'unhandledPromise',
            })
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
    const checkComponent = (name: string, fnNode: AstNode, reportNode: unknown) => {
      if (!PASCAL_CASE_RE.test(name)) return
      const params = Array.isArray(fnNode.params) ? fnNode.params : []
      if (!isAstNode(params[0]) || params[0].type !== 'ObjectPattern') return
      const body = getFunctionBody(fnNode)
      if (!body || !containsJsx(body)) return
      context.report({
        node: reportNode as never,
        messageId: 'destructuredProps',
        data: { name },
      })
    }
    return {
      FunctionDeclaration(node) {
        const ast = node as unknown as AstNode
        const id = isAstNode(ast.id) && typeof ast.id.name === 'string' ? ast.id.name : null
        if (id) checkComponent(id, ast, node)
      },
      VariableDeclarator(node) {
        const ast = node as unknown as AstNode
        const id = isAstNode(ast.id) && typeof ast.id.name === 'string' ? ast.id.name : null
        if (id && isAstNode(ast.init) && isFunctionNode(ast.init)) {
          checkComponent(id, ast.init, node)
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
        const ast = node as unknown as AstNode
        const effectName = calleeName(ast.callee)
        if (effectName !== 'createTrackedEffect' && effectName !== 'createEffect') return
        const args = Array.isArray(ast.arguments) ? ast.arguments : []
        const body = getFunctionBody(effectName === 'createEffect' ? args[1] : args[0])
        if (!body) return
        walkAst(
          body,
          (inner) => {
            if (inner.type !== 'CallExpression') return
            const name = calleeName(inner.callee)
            if (name && FORBIDDEN_IN_EFFECT.has(name)) {
              context.report({
                node: inner as unknown as typeof node,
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
