import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, chatSettings } from './models';

/**
 * AI client implementation for Azure OpenAI Service.
 * Sends prompts to the Azure OpenAI chat completions endpoint.
 */
export class AzureOpenAIClient implements AIClient {
  readonly name = 'azure-openai';
  private baseUrl = '';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;
  private customHeaders: Record<string, string> = {};

  /**
   * Configures the Azure OpenAI client with deployment endpoint and credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    if (!config.baseUrl || !config.password) {
      throw new Error('Azure OpenAI baseUrl and password (api-key) are required.');
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.password;
    this.model = config.model || DEFAULT_MODELS['azure-openai'];
    this.config = config;
    this.customHeaders = config.customHeaders ?? {};
  }

  /**
   * Sends a chat completion request to Azure OpenAI.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = `${this.baseUrl}/openai/deployments/${this.model}/chat/completions?api-version=2024-02-01`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': this.apiKey,
        ...this.customHeaders
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: prompt }],
        ...chatSettings(this.config, this.model),
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('Azure OpenAI', response);
    }
    const data = await response.json() as any;
    const usage = data.usage;
    onUsage?.({ input: usage?.prompt_tokens, output: usage?.completion_tokens, total: usage?.total_tokens });
    return answerText('Azure OpenAI', data.choices?.[0]?.message?.content, data.choices?.[0]?.finish_reason);
  }
}
