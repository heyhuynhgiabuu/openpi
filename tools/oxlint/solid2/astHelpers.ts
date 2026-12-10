export interface AstNode {
  type: string
  parent?: AstNode | null
  [key: string]: unknown
}

const SKIP_KEYS = new Set(['parent', 'range', 'loc', 'start', 'end', 'tokens', 'comments'])

export function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  )
}

export function isFunctionNode(node: AstNode): boolean {
  return (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration'
  )
}

/** Walks AST nodes in `root`, optionally skipping nested function bodies and `untrack(...)` calls. */
export function walkAst(
  root: AstNode,
  visit: (node: AstNode) => void,
  options: { stopAtFunctions?: boolean; skipUntrack?: boolean } = {}
): void {
  const { stopAtFunctions = false, skipUntrack = false } = options
  const walk = (node: AstNode, isRoot: boolean): void => {
    if (!isRoot && stopAtFunctions && isFunctionNode(node)) return
    if (skipUntrack && node.type === 'CallExpression' && calleeName(node.callee) === 'untrack') {
      return
    }
    visit(node)
    for (const [key, value] of Object.entries(node)) {
      if (SKIP_KEYS.has(key)) continue
      if (Array.isArray(value)) {
        for (const item of value) {
          if (isAstNode(item)) walk(item, false)
        }
      } else if (isAstNode(value)) {
        walk(value, false)
      }
    }
  }
  walk(root, true)
}

export function calleeName(callee: unknown): string | null {
  if (!isAstNode(callee)) return null
  if (callee.type === 'Identifier' && typeof callee.name === 'string') return callee.name
  if (callee.type === 'ChainExpression' && isAstNode(callee.expression)) {
    return calleeName(callee.expression)
  }
  return null
}

export function memberChainText(node: unknown): string | null {
  if (!isAstNode(node)) return null
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name
  if (node.type === 'ChainExpression') return memberChainText(node.expression)
  if (node.type === 'MemberExpression' && node.computed !== true) {
    const obj = memberChainText(node.object)
    const prop =
      isAstNode(node.property) && typeof node.property.name === 'string' ? node.property.name : null
    return obj && prop ? `${obj}.${prop}` : null
  }
  return null
}

export function containsJsx(root: AstNode): boolean {
  let found = false
  walkAst(root, (node) => {
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
      found = true
    }
  })
  return found
}

/** Collects `[getter, setter] = createSignal(...)` pairs declared within a file. */
export function collectSignalPairs(program: AstNode): {
  getterToSetter: Map<string, string>
  setterToGetter: Map<string, string>
} {
  const getterToSetter = new Map<string, string>()
  const setterToGetter = new Map<string, string>()
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return
    if (!isAstNode(node.id) || node.id.type !== 'ArrayPattern') return
    if (!isAstNode(node.init) || node.init.type !== 'CallExpression') return
    if (calleeName(node.init.callee) !== 'createSignal') return
    const elements = Array.isArray(node.id.elements) ? node.id.elements : []
    const [getter, setter] = elements
    if (
      isAstNode(getter) &&
      getter.type === 'Identifier' &&
      typeof getter.name === 'string' &&
      isAstNode(setter) &&
      setter.type === 'Identifier' &&
      typeof setter.name === 'string'
    ) {
      getterToSetter.set(getter.name, setter.name)
      setterToGetter.set(setter.name, getter.name)
    }
  })
  return { getterToSetter, setterToGetter }
}

export function getFunctionBody(node: unknown): AstNode | null {
  if (!isAstNode(node) || !isFunctionNode(node)) return null
  return isAstNode(node.body) ? node.body : null
}
