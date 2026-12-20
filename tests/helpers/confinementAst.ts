import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'

export function isElectronSpecifier(spec: string): boolean {
  return spec === 'electron' || spec.startsWith('electron/')
}

function moduleLiteralText(node: ts.Expression | undefined): string | null {
  if (!node) return null
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node) && node.templateSpans.length === 0) return node.head.text
  return null
}

export function extractModuleSpecifiers(
  filePath: string,
  source: string,
  mode: 'runtime' | 'any'
): string[] {
  const kind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind)
  const specs: string[] = []
  if (mode === 'any') {
    for (const ref of sf.typeReferenceDirectives) {
      if (ref.fileName) specs.push(ref.fileName)
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const spec = moduleLiteralText(node.moduleSpecifier)
      if (spec) {
        const clause = node.importClause
        const isTypeOnly =
          clause?.isTypeOnly === true ||
          (clause !== undefined &&
            !clause.name &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((el) => el.isTypeOnly))
        if (mode === 'any' || !isTypeOnly) specs.push(spec)
      }
      return
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const spec = moduleLiteralText(node.moduleSpecifier)
      if (spec) {
        const isTypeOnly =
          node.isTypeOnly ||
          (node.exportClause !== undefined &&
            ts.isNamedExports(node.exportClause) &&
            node.exportClause.elements.length > 0 &&
            node.exportClause.elements.every((el) => el.isTypeOnly))
        if (mode === 'any' || !isTypeOnly) specs.push(spec)
      }
      return
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = moduleLiteralText(node.moduleReference.expression)
      if (spec && (mode === 'any' || !node.isTypeOnly)) specs.push(spec)
      return
    }
    if (
      mode === 'any' &&
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      specs.push(node.argument.literal.text)
    }
    if (ts.isCallExpression(node)) {
      const expr = node.expression
      const isDynamicImport = expr.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(expr) && expr.text === 'require'
      const isRequireResolve =
        ts.isPropertyAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        expr.expression.text === 'require' &&
        expr.name.text === 'resolve'
      const isImportMetaResolve =
        ts.isPropertyAccessExpression(expr) &&
        ts.isMetaProperty(expr.expression) &&
        expr.name.text === 'resolve'
      if (isDynamicImport || isRequire || isRequireResolve || isImportMetaResolve) {
        const spec = moduleLiteralText(node.arguments[0])
        if (spec) specs.push(spec)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return specs
}

export function resolveRelativeModule(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  const stripped = base.replace(/\.(mjs|cjs|js)$/, '')
  const tsAlternatives =
    stripped !== base
      ? [`${stripped}.ts`, `${stripped}.tsx`, `${stripped}.mts`, `${stripped}.cts`]
      : []
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    ...tsAlternatives,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    join(base, 'index.mts'),
    join(base, 'index.cts'),
    join(base, 'index.js'),
    join(base, 'index.mjs'),
    join(base, 'index.cjs'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate) && /\.(ts|tsx|mts|cts|mjs|cjs|js)$/.test(candidate)) {
      return candidate
    }
  }
  return null
}
