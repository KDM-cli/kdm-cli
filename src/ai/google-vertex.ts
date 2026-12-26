import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, generationSettings, joinText, trimBase } from './models';

/**
 * AI client implementation for Google Vertex AI (Gemini models).
 */
export class GoogleVertexAIClient implements AIClient {
  readonly name = 'google-vertex';
  private baseUrl = '';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;

  /**
   * Configures the Vertex AI client with endpoint and credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.baseUrl = trimBase(config.baseUrl, '');
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS['google-vertex'];
    this.config = config;
  }

  /**
   * Sends a content generation request to Vertex AI.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = `${this.baseUrl}/v1/projects/-/locations/-/publishers/google/models/${this.model}:generateContent`;
    const settings = generationSettings(this.config, this.model);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`, ...this.config.customHeaders },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { ...settings, maxTokens: undefined, maxOutputTokens: settings.maxTokens },
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('Google Vertex', response);
    }
    const data = await response.json() as any;
    const usage = data.usageMetadata;
    onUsage?.({ input: usage?.promptTokenCount, output: usage?.candidatesTokenCount, total: usage?.totalTokenCount });
    return answerText('Google Vertex', joinText(data.candidates?.[0]?.content?.parts), data.candidates?.[0]?.finishReason);
  }
}
