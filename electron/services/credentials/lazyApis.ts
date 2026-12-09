import type { ProviderStreams } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { azureOpenAIResponsesApi } from '@earendil-works/pi-ai/api/azure-openai-responses.lazy'
import { bedrockConverseStreamApi } from '@earendil-works/pi-ai/api/bedrock-converse-stream.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { googleVertexApi } from '@earendil-works/pi-ai/api/google-vertex.lazy'
import { mistralConversationsApi } from '@earendil-works/pi-ai/api/mistral-conversations.lazy'
import { openAICodexResponsesApi } from '@earendil-works/pi-ai/api/openai-codex-responses.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { piMessagesApi } from '@earendil-works/pi-ai/api/pi-messages.lazy'

/** Chat APIs supported by OpenPi's `models.json` custom provider loader. */
export const SUPPORTED_CHAT_APIS = [
  'anthropic-messages',
  'azure-openai-responses',
  'bedrock-converse-stream',
  'google-generative-ai',
  'google-vertex',
  'mistral-conversations',
  'openai-codex-responses',
  'openai-completions',
  'openai-responses',
  'pi-messages',
] as const

export type SupportedChatApi = (typeof SUPPORTED_CHAT_APIS)[number]

/** Resolve a supported `models.json` chat API id to its lazy `@earendil-works/pi-ai` stream factory. */
export function lazyChatApiFor(api: SupportedChatApi): ProviderStreams {
  switch (api) {
    case 'anthropic-messages':
      return anthropicMessagesApi()
    case 'azure-openai-responses':
      return azureOpenAIResponsesApi()
    case 'bedrock-converse-stream':
      return bedrockConverseStreamApi()
    case 'google-generative-ai':
      return googleGenerativeAIApi()
    case 'google-vertex':
      return googleVertexApi()
    case 'mistral-conversations':
      return mistralConversationsApi()
    case 'openai-codex-responses':
      return openAICodexResponsesApi()
    case 'openai-completions':
      return openAICompletionsApi()
    case 'openai-responses':
      return openAIResponsesApi()
    case 'pi-messages':
      return piMessagesApi()
    default: {
      const exhaustive: never = api
      throw new Error(`Unsupported chat API: ${String(exhaustive)}`)
    }
  }
}
