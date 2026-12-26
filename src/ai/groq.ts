import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, chatSettings, trimBase } from './models';

/**
 * AI client implementation for Groq's fast inference API.
 * Uses the OpenAI-compatible chat completions endpoint.
 */
export class GroqAIClient implements AIClient {
  readonly name = 'groq';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;

  /**
   * Configures the Groq client with API credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS.groq;
    this.config = config;
  }

  /**
   * Sends a chat completion request to Groq.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = `${trimBase(this.config.baseUrl, 'https://api.groq.com/openai/v1').replace(/\/chat\/completions$/, '')}/chat/completions`;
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
      throw new ProviderHttpError('Groq', response);
    }
    const data = await response.json() as any;
    const usage = data.usage;
    onUsage?.({ input: usage?.prompt_tokens, output: usage?.completion_tokens, total: usage?.total_tokens });
    return answerText('Groq', data.choices?.[0]?.message?.content, data.choices?.[0]?.finish_reason);
  }
}
