import type { Api, Model, ModelInputModality } from '@earendil-works/pi-ai'

/** Fully typed minimal chat model for vision-gate and input-preparation tests. */
export function makeTestModel(overrides: {
  id: string
  name: string
  input: ModelInputModality[]
}): Model<Api> {
  return {
    id: overrides.id,
    name: overrides.name,
    api: 'anthropic-messages',
    provider: 'faux',
    baseUrl: 'https://example.invalid',
    input: overrides.input,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 100_000,
    maxTokens: 8_192,
  }
}
