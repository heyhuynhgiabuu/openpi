/**
 * Vitest global setup.
 *
 * Provides a minimal in-memory localStorage stub because the jsdom version
 * bundled with this vitest environment does not wire Storage.clear(), causing
 * tests that call localStorage.clear() to throw TypeError.
 *
 * Note: @testing-library/jest-dom is an *optional* peer dep of
 * vite-plugin-solid and is NOT in package-lock.json, so importing it here
 * would break `npm ci` on CI runners.  Add it explicitly to devDependencies
 * before importing it.
 */
import { TextDecoder, TextEncoder } from 'node:util'

// The jsdom environment swaps realm intrinsics onto globalThis: Uint8Array no
// longer matches the class that Node's TextEncoder/TextDecoder close over.
// esbuild >= 0.28 (pulled in by @earendil-works/chord via pi-coding-agent
// 0.85.0) asserts `new TextEncoder().encode("") instanceof Uint8Array` at
// module init and refuses to load on that mismatch. Wrap the Node encoders so
// they hand back arrays constructed from the *global* realm, restoring the
// invariant esbuild checks. setupFiles always run before test collection.
const GlobalUint8Array = globalThis.Uint8Array
const nodeEncoder = new TextEncoder()
const NodeTextDecoder = globalThis.TextDecoder

class RealmSafeTextEncoder {
  encoding(): string {
    return 'utf-8'
  }

  encode(input = ''): Uint8Array {
    const bytes = nodeEncoder.encode(input)
    const out = new GlobalUint8Array(bytes.length)
    out.set(bytes)
    return out
  }

  encodeInto(source: string, destination: Uint8Array): { read: number; written: number } {
    return nodeEncoder.encodeInto(source, destination)
  }
}

// One real decoder per instance, with its label and options: `decode(chunk, { stream: true })`
// keeps a multi-byte character split across chunks, as in a browser.
class RealmSafeTextDecoder {
  readonly #decoder: InstanceType<typeof NodeTextDecoder>

  constructor(label?: string, options?: TextDecoderOptions) {
    this.#decoder = new NodeTextDecoder(label, options)
  }

  get encoding(): string {
    return this.#decoder.encoding
  }

  get fatal(): boolean {
    return this.#decoder.fatal
  }

  get ignoreBOM(): boolean {
    return this.#decoder.ignoreBOM
  }

  decode(input?: ArrayBuffer | ArrayBufferView | null, options?: TextDecodeOptions): string {
    return this.#decoder.decode(
      input as unknown as Parameters<InstanceType<typeof NodeTextDecoder>['decode']>[0],
      options
    )
  }
}

Object.defineProperty(globalThis, 'TextEncoder', {
  configurable: true,
  value: RealmSafeTextEncoder as unknown as typeof TextEncoder,
})
Object.defineProperty(globalThis, 'TextDecoder', {
  configurable: true,
  value: RealmSafeTextDecoder as unknown as typeof TextDecoder,
})

const store: Record<string, string> = {}

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => {
      store[k] = v
    },
    removeItem: (k: string) => {
      delete store[k]
    },
    clear: () => {
      for (const k of Object.keys(store)) delete store[k]
    },
    get length() {
      return Object.keys(store).length
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
  } satisfies Storage,
})

// jsdom implements no layout, so Element.scrollIntoView is missing entirely
// rather than a no-op. The session map and command palette call it to keep the
// keyboard cursor visible; without this the call throws inside a Solid
// computation and vitest reports unhandled errors even when every test passes.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {}
}
