import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, acceptsSampling, answerText, generationSettings, joinText } from './models';

/**
 * Formats the Anthropic URL based on custom base url configurations.
 * @param baseUrl Configured base URL or undefined.
 * @returns Formatted messages URL.
 */
const formatAnthropicUrl = (baseUrl?: string): string => {
  const base = baseUrl || 'https://api.anthropic.com/v1/messages';
  const url = base.replace(/\/$/, '');
  if (url.endsWith('/v1')) {
    return `${url}/messages`;
  }
  if (!url.includes('/messages')) {
    return `${url}/messages`;
  }
  return url;
};

/**
 * Builds the Anthropic payload body.
 * @param params Option parameters for the Anthropic payload.
 * @returns Payload body object.
 */
const buildAnthropicBody = (params: {
  model: string;
  prompt: string;
  config: AIProviderConfig;
}) => {
  const { temperature, topP, topK, maxTokens } = generationSettings(params.config, params.model);
  // Some Claude models reject temperature together with top_p. An explicit top_p wins.
  const nucleus = topP !== undefined && topP !== 1;
  return {
    model: params.model,
    messages: [{ role: 'user', content: params.prompt }],
    // This API requires a limit, and thinking counts towards it.
    max_tokens: maxTokens ?? (acceptsSampling(params.model) ? 2048 : 16000),
    temperature: nucleus ? undefined : temperature,
    top_p: nucleus ? topP : undefined,
    top_k: topK,
  };
};

/**
 * AI client implementation for querying Anthropic Claude models.
 */
export class AnthropicAIClient implements AIClient {
  readonly name = 'anthropic';
  private config!: AIProviderConfig;

  /**
   * Configures the client, ensuring the Anthropic API key is provided.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.config = {
      ...config,
      baseUrl: config.baseUrl ?? 'https://api.anthropic.com/v1/messages',
      model: config.model || DEFAULT_MODELS.anthropic,
    };
    if (!this.config.password) {
      throw new Error('API key (password) is required for anthropic provider');
    }
  }

  /**
   * Sends a message request to the Anthropic messages API.
   * @param prompt The string prompt.
   * @returns The generated response string.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = formatAnthropicUrl(this.config.baseUrl);
    const body = buildAnthropicBody({
      model: this.config.model,
      prompt,
      config: this.config,
    });

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.config.password!,
        'anthropic-version': '2023-06-01',
        ...this.config.customHeaders,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new ProviderHttpError('Anthropic', res);
    }

    const data: any = await res.json();
    const usage = data.usage;
    onUsage?.({
      input: usage?.input_tokens == null ? undefined : usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
      output: usage?.output_tokens,
    });
    return answerText('Anthropic', joinText(data.content), data.stop_reason);
  }
}
