import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, generationSettings, trimBase } from './models';

/**
 * AI client implementation for Cohere's Generate API.
 */
export class CohereAIClient implements AIClient {
  readonly name = 'cohere';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;

  /**
   * Configures the Cohere client with API credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS.cohere;
    this.config = config;
  }

  /**
   * Sends a chat request to Cohere's chat endpoint.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const base = trimBase(this.config.baseUrl, 'https://api.cohere.ai').replace(/\/v1(?:\/chat)?$/, '');
    const url = `${base}/v1/chat`;
    const { temperature, topP, topK, maxTokens } = generationSettings(this.config, this.model);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`, ...this.config.customHeaders },
      body: JSON.stringify({
        message: prompt, model: this.model, temperature, max_tokens: maxTokens, k: topK,
        // Cohere accepts at most 0.99 here. 1 means no limit, which is the same as leaving it out.
        p: topP !== undefined && topP < 1 ? Math.min(topP, 0.99) : undefined,
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('Cohere', response);
    }
    const data = await response.json() as any;
    onUsage?.({ input: data.meta?.tokens?.input_tokens, output: data.meta?.tokens?.output_tokens });
    return answerText('Cohere', data.text, data.finish_reason);
  }
}
