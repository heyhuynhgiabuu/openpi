import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ToolHookCall } from '@earendil-works/pi-durable'
import type {
  ConfirmRememberOption,
  ExtensionUiRequest,
  ExtensionUiResponse,
} from '../../../src/lib/extensionUiTypes'
import type {
  PermissionMode,
  PermissionRule,
  PermissionRuleAction,
  PermissionRuleCategory,
  PermissionScope,
} from '../../../src/lib/permissionTypes'
import { matchPermissionRule } from '../../services/permissionStore'
import {
  canonicalizeLocalPath,
  checkProtectedPath,
  type PathViolation,
} from '../../services/protectedPaths'
import type { ConversationPolicyState, PolicyGrantMeta } from './policyDoc'
import { checkRemoteProtectedPath, resolveToolPath } from './policyPath'
import { planReview } from './review'
import type { PolicyEvalContext, UnifiedPolicyPlan } from './policyEvaluation'
import type { ReviewDecision } from './review'

export function makeConfirmGate(
  callId: string,
  title: string,
  message: string,
  denyBlock: string,
  options: PolicyEvalContext,
  defaultTimeoutMs: number,
  rememberOptions?: ConfirmRememberOption[],
  grantMeta?: PolicyGrantMeta
): Extract<UnifiedPolicyPlan, { kind: 'gate' }> {
  const request: ExtensionUiRequest = { id: randomUUID(), method: 'confirm', title, message }
  if (rememberOptions?.length) request.rememberOptions = rememberOptions
  if (!options.durable) request.timeout = options.timeoutMs ?? defaultTimeoutMs
  return {
    kind: 'gate',
    signalKey: `policy:${callId}`,
    request,
    grantMeta,
    evaluate: (answer: ExtensionUiResponse): ReviewDecision =>
      answer.cancelled !== true && answer.confirmed === true ? undefined : { block: denyBlock },
  }
}

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'

export function isUnderRoot(targetPath: string, rootDir: string): boolean {
  const norm = (value: string) => {
    const canonical = canonicalizeLocalPath(value)
    return CASE_INSENSITIVE_FS ? canonical.toLowerCase() : canonical
  }
  const rel = path.relative(norm(rootDir), norm(targetPath))
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(rel)
}

function isAllowedSkillRead(resolved: string, options: PolicyEvalContext): boolean {
  if (options.isRemote || options.isGondolin) return false
  const home = homedir()
  const roots: string[] = [
    path.join(home, '.pi', 'agent', 'skills'),
    path.join(home, '.pi', 'agent', 'prompts'),
    path.join(home, '.agents', 'skills'),
  ]
  if (options.userAgentDir) {
    roots.push(path.join(options.userAgentDir, 'skills'))
    roots.push(path.join(options.userAgentDir, 'prompts'))
  }
  if (options.allowedReadRoots) roots.push(...options.allowedReadRoots)
  return roots.some((root) => isUnderRoot(resolved, root))
}

export function isAllowedAttachmentRead(resolved: string, options: PolicyEvalContext): boolean {
  if (options.isRemote || options.isGondolin || !options.allowedReadRoots?.length) return false
  return options.allowedReadRoots.some((root) => isUnderRoot(resolved, root))
}

export function checkPathViolation(
  resolved: string,
  options: PolicyEvalContext
): PathViolation | null {
  if (!options.isRemote) {
    const violation = checkProtectedPath(resolved, options.workspacePath ?? null)
    // Narrow read-only carve-out: only waive `coca-app-data` / `outside-workspace` for explicit
    // per-conversation attachment dirs on `read` calls (never write/edit, never .env/SSH keys).
    if (
      violation &&
      options.isReadOnlyAttachmentCall &&
      (violation.rule === 'coca-app-data' || violation.rule === 'outside-workspace') &&
      isAllowedAttachmentRead(resolved, options)
    ) {
      return null
    }
    return violation
  }
  const lexical = checkRemoteProtectedPath(resolved, options.workspacePath ?? null)
  if (lexical?.level === 'hard') return lexical
  if (options.canonicalRemotePath && options.canonicalRemotePath !== resolved) {
    const canonical = checkRemoteProtectedPath(
      options.canonicalRemotePath,
      options.workspacePath ?? null
    )
    if (canonical?.level === 'hard') return canonical
    return lexical ?? canonical
  }
  return lexical
}

function matchFileRule(
  rules: readonly PermissionRule[],
  scope: PermissionScope,
  category: PermissionRuleCategory,
  resolved: string,
  canonicalRemote?: string | null
): PermissionRuleAction | null {
  const lexical = matchPermissionRule(rules, scope, category, resolved)
  if (!canonicalRemote || canonicalRemote === resolved) return lexical
  const canonical = matchPermissionRule(rules, scope, category, canonicalRemote)
  if (lexical === 'deny' || canonical === 'deny') return 'deny'
  if (lexical === 'ask' || canonical === 'ask') return 'ask'
  // Remote `allow` requires the canonical destination to stay inside the allowed rule.
  return canonical === 'allow' ? 'allow' : null
}

export async function planFileToolPolicy(params: {
  call: ToolHookCall
  target: string
  options: PolicyEvalContext
  scope: PermissionScope
  mode: PermissionMode
  rules: readonly PermissionRule[]
  doc: ConversationPolicyState
  makeConfirm: (
    title: string,
    message: string,
    denyBlock: string,
    rememberOptions?: ConfirmRememberOption[],
    grantMeta?: PolicyGrantMeta
  ) => UnifiedPolicyPlan
}): Promise<UnifiedPolicyPlan> {
  const { call, target, options, scope, mode, rules, doc, makeConfirm } = params
  const resolved = resolveToolPath(
    target,
    options.workspacePath,
    options.isRemote,
    options.isGondolin
  )
  const category = call.name === 'read' ? 'file_read' : 'file_write'
  const ruleAction = matchFileRule(
    rules,
    scope,
    category,
    resolved,
    options.isRemote ? options.canonicalRemotePath : null
  )
  if (ruleAction === 'deny') {
    return {
      kind: 'block',
      reason: `Blocked by permission rule: ${call.name} on ${resolved} is denied.`,
    }
  }
  const canonicalPath = options.isRemote
    ? (options.canonicalRemotePath ?? resolved)
    : canonicalizeLocalPath(resolved)
  const matchesGrantedPath = (granted: string) =>
    !options.isRemote && CASE_INSENSITIVE_FS
      ? granted.toLowerCase() === canonicalPath.toLowerCase()
      : granted === canonicalPath
  const convAllowed =
    ruleAction !== 'ask' &&
    (category === 'file_read'
      ? doc.allowedReadPaths?.some(matchesGrantedPath) === true
      : doc.allowedWritePaths?.some(matchesGrantedPath) === true)
  const explicitlyAllowed = ruleAction === 'allow' || convAllowed

  let violation = checkPathViolation(resolved, options)
  if (violation && violation.level !== 'soft' && violation.level !== 'scope') violation = null
  if (
    violation &&
    call.name === 'read' &&
    violation.rule === 'pi-memory' &&
    options.workspacePath &&
    !options.isRemote &&
    isUnderRoot(resolved, options.workspacePath)
  ) {
    violation = null
  }
  if (
    violation &&
    call.name === 'read' &&
    violation.level === 'scope' &&
    isAllowedSkillRead(resolved, options)
  ) {
    violation = null
  }

  const isMutatingFile = call.name === 'write' || call.name === 'edit'
  const reviewPrefOn = options.review
    ? options.review.isEnabled
      ? options.review.isEnabled()
      : options.review.enabled
    : false
  const wantsMutationGate =
    isMutatingFile &&
    (mode === 'strict' || (mode === 'scoped' && reviewPrefOn)) &&
    !doc.skipPreApplyReview &&
    !explicitlyAllowed

  if (wantsMutationGate && options.review) {
    const planned = await planReview(
      { ...options.review, enabled: true, isEnabled: () => true },
      call,
      options.signal,
      options.workspacePath ?? undefined,
      options.conversationId,
      options.isRemote,
      options.ctx
    )
    if (planned) {
      if (violation) {
        const warning = `[Protected path: ${violation.reason}]`
        if (planned.request.method === 'preapply_review') {
          planned.request.review.summary = `${warning} · ${planned.request.review.summary}`
        } else if (planned.request.method === 'confirm') {
          planned.request.message = `${warning}\n\n${planned.request.message ?? ''}`
        }
      }
      return {
        kind: 'gate',
        signalKey: `review:${call.id}`,
        request: planned.request,
        skipPreApplyEligible: violation === null && ruleAction !== 'ask',
        evaluate: planned.evaluate,
      }
    }
  }

  // Broad directory `Allow` rules waive `scope` (outside-workspace), but never waive `soft`
  // protected files (`.pi/mcp.json`, `.pi/agents/`, `.zshrc`, `MEMORY.md`); only an explicit
  // per-conversation approval of that exact canonical file waives `soft`.
  const violationWaived =
    violation === null ? true : violation.level === 'soft' ? convAllowed : explicitlyAllowed
  const needsConfirm =
    wantsMutationGate || (!violationWaived && mode !== 'yolo') || ruleAction === 'ask'
  if (!needsConfirm) return { kind: 'allow' }

  const reason =
    violation?.reason ??
    (wantsMutationGate
      ? `${mode === 'strict' ? 'Strict mode' : 'Pre-apply review'} requires confirmation before ${call.name}.`
      : `Permission rule requires confirmation before ${call.name}.`)
  const ruleLabel = violation?.rule ?? (wantsMutationGate ? `mode:${mode}` : 'permission-rule')
  const rememberOptions: ConfirmRememberOption[] | undefined =
    ruleAction === 'ask'
      ? undefined
      : violation?.level === 'soft'
        ? [{ scope: 'conversation', label: 'Allow for conversation' }]
        : [
            { scope: 'conversation', label: 'Allow for conversation' },
            { scope: 'always', label: 'Always allow' },
          ]
  return makeConfirm(
    violation ? `Confirm ${call.name} on protected path` : `Confirm ${call.name}`,
    `${reason}\n\nPath: ${resolved}\nRule: ${ruleLabel}`,
    `Blocked by desktop policy: ${reason} (${ruleLabel}) — confirmation denied`,
    rememberOptions,
    rememberOptions ? { kind: category, path: canonicalPath, scope } : undefined
  )
}
