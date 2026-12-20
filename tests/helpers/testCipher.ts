import { createAesGcmCredentialCipher } from '../../daemon/credentialCipher'
import type { CredentialCipher } from '../../electron/services/credentials/credentialStore'

const TEST_MASTER_KEY = Buffer.from(
  '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
  'hex'
)

export function createTestCredentialCipher(keyId = 'test-key'): CredentialCipher {
  return createAesGcmCredentialCipher({ active: { keyId, key: TEST_MASTER_KEY } })
}
