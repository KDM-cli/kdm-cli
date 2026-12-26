import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, chatSettings } from './models';

/**
 * Formats the standard OpenAI URL based on user custom base url configuration.
 * @param baseUrl User configured base URL or undefined.
 * @returns Formatted completions URL.
 */
const formatOpenAIUrl = (baseUrl?: string): string => {
  const base = baseUrl || 'https://api.openai.com/v1/chat/completions';
  const url = base.replace(/\/$/, '');
  if (url.endsWith('/v1')) {
    return `${url}/chat/completions`;
  }
  if (!url.includes('/chat/completions')) {
    return `${url}/chat/completions`;
  }
  return url;
};

/**
 * Builds the OpenAI payload body.
 * @param params Option parameters for the OpenAI payload.
 * @returns Payload body object.
 */
const buildOpenAIBody = (params: {
  model: string;
  prompt: string;
  config: AIProviderConfig;
}) => ({
  model: params.model,
  messages: [{ role: 'user', content: params.prompt }],
  ...chatSettings(params.config, params.model),
});

/**
 * AI client implementation for querying OpenAI compatible APIs.
 */
export class OpenAIAIClient implements AIClient {
  readonly name = 'openai';
  private config!: AIProviderConfig;

  /**
   * Configures the client, ensuring the API key is set.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.config = {
      ...config,
      baseUrl: config.baseUrl ?? 'https://api.openai.com/v1/chat/completions',
      model: config.model || DEFAULT_MODELS.openai,
    };
    if (!this.config.password) {
      throw new Error('API key (password) is required for openai provider');
    }
  }

  /**
   * Sends a chat completion query to the OpenAI API.
   * @param prompt The string prompt.
   * @returns The generated response string.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = formatOpenAIUrl(this.config.baseUrl);
    const body = buildOpenAIBody({
      model: this.config.model,
      prompt,
      config: this.config,
    });

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.password}`,
        ...this.config.customHeaders,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new ProviderHttpError('OpenAI', res);
    }

    const data: any = await res.json();
    const usage = data.usage;
    onUsage?.({ input: usage?.prompt_tokens, output: usage?.completion_tokens, total: usage?.total_tokens });
    return answerText('OpenAI', data.choices?.[0]?.message?.content, data.choices?.[0]?.finish_reason);
  }
}
