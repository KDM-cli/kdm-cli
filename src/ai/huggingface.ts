import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, chatSettings, trimBase } from './models';

/**
 * AI client implementation for Hugging Face Inference Providers.
 * The older api-inference.huggingface.co host has been shut down.
 */
export class HuggingFaceAIClient implements AIClient {
  readonly name = 'huggingface';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;

  /**
   * Configures the Hugging Face client with API token and model.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS.huggingface;
    this.config = config;
  }

  /**
   * Sends a chat completion request through the Hugging Face router.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = `${trimBase(this.config.baseUrl, 'https://router.huggingface.co/v1').replace(/\/chat\/completions$/, '')}/chat/completions`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`, ...this.config.customHeaders },
      body: JSON.stringify({
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        ...chatSettings(this.config, this.model),
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('Hugging Face', response);
    }
    const data = await response.json() as any;
    const usage = data.usage;
    onUsage?.({ input: usage?.prompt_tokens, output: usage?.completion_tokens, total: usage?.total_tokens });
    return answerText('Hugging Face', data.choices?.[0]?.message?.content, data.choices?.[0]?.finish_reason);
  }
}
