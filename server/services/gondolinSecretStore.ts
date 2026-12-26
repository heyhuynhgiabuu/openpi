import { isUint8Array } from 'node:util/types'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { CredentialCipher } from './credentials/credentialStore'
import { normalizeNetworkHostPattern } from './egressPolicy'

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

const DENIED_SECRET_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'SHELL',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'IFS',
  'ENV',
  'BASH_ENV',
  'PROMPT_COMMAND',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'RUBYOPT',
  'PERL5OPT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
])

const DENIED_SECRET_PREFIXES: readonly string[] = ['LD_', 'DYLD_', 'COCA_', 'OPENPI_', 'GONDOLIN_']

export interface GondolinSecretMeta {
  readonly name: string
  readonly hosts: readonly string[]
  readonly updatedAt: number
}

export interface GondolinSecretInput {
  readonly name: string
  readonly hosts: readonly string[]
  readonly value: string
}

export interface GondolinResolvedSecret {
  readonly hosts: string[]
  readonly value: string
}

export interface GondolinSecretStore {
  listSecrets(): Promise<GondolinSecretMeta[]>
  setSecret(input: GondolinSecretInput): Promise<GondolinSecretMeta>
  deleteSecret(name: string): Promise<boolean>
  resolveSecretsForVm(): Promise<Record<string, GondolinResolvedSecret>>
  onChange(listener: () => void): () => void
}

const hostsArraySchema = z.array(z.string().trim().min(1)).min(1).max(16)

const binarySchema = z.custom<Uint8Array | Buffer>(
  (val): val is Uint8Array | Buffer => Buffer.isBuffer(val) || isUint8Array(val)
)

const secretRowSchema = z.object({
  name: z.string(),
  hosts_json: z.string(),
  encrypted_value: binarySchema,
  updated_at: z.number(),
})

const secretMetaRowSchema = z.object({
  name: z.string(),
  hosts_json: z.string(),
  updated_at: z.number(),
})

export function validateGondolinSecretName(raw: string): string {
  const name = raw.trim()
  if (!ENV_NAME_RE.test(name)) {
    throw new Error(
      'Secret name must be a valid POSIX env var (letters, digits, underscores; max 64 chars)'
    )
  }
  const upper = name.toUpperCase()
  if (
    DENIED_SECRET_NAMES.has(upper) ||
    DENIED_SECRET_PREFIXES.some((prefix) => upper.startsWith(prefix))
  ) {
    throw new Error(`Secret name "${name}" is reserved and cannot be used in Gondolin micro-VMs`)
  }
  return name
}

export function validateGondolinSecretHosts(rawHosts: readonly string[]): string[] {
  const parsed = hostsArraySchema.parse(rawHosts)
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of parsed) {
    if (raw.includes('*')) {
      throw new Error(
        `Wildcard host "${raw}" is not allowed for Gondolin secrets; specify exact hostnames`
      )
    }
    const normalized = normalizeNetworkHostPattern(raw)
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  if (out.length === 0) throw new Error('At least one exact destination hostname is required')
  return out
}

function validateSecretValue(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 16_384 || raw.includes('\0')) {
    throw new Error('Secret value must be a non-empty string (max 16384 chars) without NUL bytes')
  }
  return raw
}

function parseStoredHosts(hostsJson: string, name: string): string[] {
  let decoded: unknown
  try {
    decoded = JSON.parse(hostsJson)
  } catch {
    throw new Error(`Corrupted host allowlist for Gondolin secret "${name}"`)
  }
  return validateGondolinSecretHosts(hostsArraySchema.parse(decoded))
}

export function createGondolinSecretStore(
  db: SqliteDatabase,
  cipher: CredentialCipher
): GondolinSecretStore {
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // Isolate listener failures.
      }
    }
  }

  return {
    async listSecrets(): Promise<GondolinSecretMeta[]> {
      const rows = await db.all<Record<string, unknown>>(
        'select name, hosts_json, updated_at from gondolin_secrets order by name asc'
      )
      const out: GondolinSecretMeta[] = []
      for (const raw of rows) {
        const parsed = secretMetaRowSchema.safeParse(raw)
        if (!parsed.success) continue
        try {
          out.push({
            name: parsed.data.name,
            hosts: parseStoredHosts(parsed.data.hosts_json, parsed.data.name),
            updatedAt: parsed.data.updated_at,
          })
        } catch {
          // Skip malformed metadata rows in listing.
        }
      }
      return out
    },

    async setSecret(input: GondolinSecretInput): Promise<GondolinSecretMeta> {
      const name = validateGondolinSecretName(input.name)
      const hosts = validateGondolinSecretHosts(input.hosts)
      const value = validateSecretValue(input.value)
      if (!(await cipher.isAvailable())) {
        throw new Error(
          `Cannot store Gondolin secret "${name}": master key encryption is unavailable`
        )
      }
      const encrypted = await cipher.encrypt(value)
      const updatedAt = Date.now()
      await db.run(
        `insert into gondolin_secrets (name, hosts_json, encrypted_value, updated_at)
         values (?, ?, ?, ?)
         on conflict(name) do update set
           hosts_json = excluded.hosts_json,
           encrypted_value = excluded.encrypted_value,
           updated_at = excluded.updated_at`,
        name,
        JSON.stringify(hosts),
        new Uint8Array(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength),
        updatedAt
      )
      notify()
      return { name, hosts, updatedAt }
    },

    async deleteSecret(rawName: string): Promise<boolean> {
      const name = rawName.trim()
      if (!name) return false
      const count = await db.runCounted('delete from gondolin_secrets where name = ?', name)
      if (count === 0) return false
      notify()
      return true
    },

    async resolveSecretsForVm(): Promise<Record<string, GondolinResolvedSecret>> {
      const rows = await db.all<Record<string, unknown>>(
        'select name, hosts_json, encrypted_value, updated_at from gondolin_secrets order by name asc'
      )
      if (rows.length === 0) return {}
      if (!(await cipher.isAvailable())) {
        throw new Error(
          'Cannot boot Gondolin micro-VM: master key encryption is unavailable to decrypt configured secrets'
        )
      }
      const resolved: Record<string, GondolinResolvedSecret> = {}
      for (const raw of rows) {
        const parsed = secretRowSchema.safeParse(raw)
        if (!parsed.success) {
          throw new Error('Cannot boot Gondolin micro-VM: corrupted gondolin_secrets row')
        }
        const name = validateGondolinSecretName(parsed.data.name)
        const hosts = parseStoredHosts(parsed.data.hosts_json, name)
        const blob = Buffer.isBuffer(parsed.data.encrypted_value)
          ? parsed.data.encrypted_value
          : Buffer.from(parsed.data.encrypted_value)
        let plaintext: string
        try {
          plaintext = await cipher.decrypt(blob)
        } catch {
          throw new Error(
            `Cannot boot Gondolin micro-VM: failed to decrypt configured secret "${name}"`
          )
        }
        resolved[name] = { hosts, value: plaintext }
      }
      return resolved
    },

    onChange(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
