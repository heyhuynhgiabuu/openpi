import type { ESTree } from '@oxlint/plugins'

export type AnyNode = ESTree.Node

export function isNode(value: unknown): value is AnyNode {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

export function isFunctionNode(
  node: AnyNode
): node is ESTree.ArrowFunctionExpression | ESTree.FunctionExpression | ESTree.FunctionDeclaration {
  return (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration'
  )
}

const SKIP_KEYS = new Set(['parent', 'range', 'loc', 'start', 'end', 'tokens', 'comments'])

/** Walks ESTree nodes in `root`, optionally stopping at nested functions or `untrack(...)` calls. */
export function walkAst(
  root: AnyNode,
  visit: (node: AnyNode) => void,
  options: { stopAtFunctions?: boolean; skipUntrack?: boolean } = {}
): void {
  const { stopAtFunctions = false, skipUntrack = false } = options
  const walk = (node: AnyNode, isRoot: boolean): void => {
    if (!isRoot && stopAtFunctions && isFunctionNode(node)) return
    if (skipUntrack && node.type === 'CallExpression' && calleeName(node.callee) === 'untrack') {
      return
    }
    visit(node)
    for (const [key, value] of Object.entries(node)) {
      if (SKIP_KEYS.has(key)) continue
      if (Array.isArray(value)) {
        for (const item of value) {
          if (isNode(item)) walk(item, false)
        }
      } else if (isNode(value)) {
        walk(value, false)
      }
    }
  }
  walk(root, true)
}

export function calleeName(
  callee: ESTree.Expression | ESTree.Super | ESTree.PrivateIdentifier
): string | null {
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'ChainExpression') return calleeName(callee.expression)
  return null
}

export function memberChainText(
  node: ESTree.Expression | ESTree.Super | ESTree.PrivateIdentifier
): string | null {
  if (node.type === 'Identifier') return node.name
  if (node.type === 'ChainExpression') return memberChainText(node.expression)
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    const obj = memberChainText(node.object)
    return obj ? `${obj}.${node.property.name}` : null
  }
  return null
}

export function containsJsx(root: AnyNode): boolean {
  let found = false
  walkAst(root, (node) => {
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') found = true
  })
  return found
}

function collectSignalsInBlock(
  root: AnyNode,
  getterToSetter: Map<string, string>,
  setterToGetter: Map<string, string>
): void {
  walkAst(
    root,
    (node) => {
      if (node.type !== 'VariableDeclarator') return
      if (node.id.type !== 'ArrayPattern') return
      if (!node.init || node.init.type !== 'CallExpression') return
      if (calleeName(node.init.callee) !== 'createSignal') return
      const [getter, setter] = node.id.elements
      if (getter?.type === 'Identifier' && setter?.type === 'Identifier') {
        getterToSetter.set(getter.name, setter.name)
        setterToGetter.set(setter.name, getter.name)
      }
    },
    { stopAtFunctions: true }
  )
}

/**
 * Collects `[getter, setter] = createSignal(...)` pairs visible from `node` by walking its
 * enclosing function scopes outward to `Program`, preventing cross-component name collisions.
 */
export function collectSignalPairsForScope(node: AnyNode): {
  getterToSetter: Map<string, string>
  setterToGetter: Map<string, string>
} {
  const scopes: AnyNode[] = []
  let current: AnyNode | null | undefined = node.parent
  while (current) {
    if (isFunctionNode(current)) scopes.push(current.body)
    else if (current.type === 'Program') scopes.push(current)
    current = current.parent
  }
  const getterToSetter = new Map<string, string>()
  const setterToGetter = new Map<string, string>()
  // Apply outer-to-inner so inner component declarations shadow module-level ones.
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    collectSignalsInBlock(scopes[i], getterToSetter, setterToGetter)
  }
  return { getterToSetter, setterToGetter }
}

export function getFunctionBody(node: ESTree.Node | null | undefined): AnyNode | null {
  if (!node || !isFunctionNode(node)) return null
  return node.body
}
