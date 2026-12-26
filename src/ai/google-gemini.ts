import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, generationSettings, joinText } from './models';

/**
 * AI client implementation for Google Gemini API.
 */
export class GoogleGeminiAIClient implements AIClient {
  readonly name = 'google-gemini';
  private baseUrl = 'https://generativelanguage.googleapis.com';
  private apiKey = '';
  private model = '';
  private temperature = 0.7;
  private customHeaders?: Record<string, string>;
  private config!: AIProviderConfig;

  /**
   * Configures the Google Gemini client with API credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    if (!config.password) {
      throw new Error('API key (password) is required for google-gemini provider');
    }
    this.baseUrl = config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : 'https://generativelanguage.googleapis.com';
    this.apiKey = config.password;
    this.model = config.model || DEFAULT_MODELS['google-gemini'];
    this.temperature = config.temperature ?? 0.7;
    this.customHeaders = config.customHeaders;
    this.config = config;
  }

  /**
   * Sends a content generation request to Google Gemini.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = `${this.baseUrl}/v1beta/models/${this.model}:generateContent`;
    const settings = generationSettings(this.config, this.model);
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
        ...this.customHeaders,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { ...settings, maxTokens: undefined, maxOutputTokens: settings.maxTokens },
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('Google Gemini', response);
    }
    const data = (await response.json()) as any;
    const usage = data.usageMetadata;
    onUsage?.({ input: usage?.promptTokenCount, output: usage?.candidatesTokenCount, total: usage?.totalTokenCount });
    return answerText('Google Gemini', joinText(data.candidates?.[0]?.content?.parts), data.candidates?.[0]?.finishReason);
  }

  /**
   * Applies sliding window truncation to input exceeding limit to avoid token exhaustion.
   * @param input Raw log or prompt string.
   * @param limit Maximum character limit (default 100,000).
   */
  truncatePrompt(input: string, limit = 100_000): { text: string; truncated: boolean } {
    if (input.length <= limit) return { text: input, truncated: false };
    const slice = input.slice(-limit);
    return {
      text: `[... Truncated earlier log entries ...]\n` + slice,
      truncated: true,
    };
  }

  /**
   * Safely parses tool call JSON payload from model response, handling truncation or syntax errors.
   */
  safeParseToolCall(raw: string): { success: boolean; data?: any; error?: string } {
    try {
      const parsed = JSON.parse(raw);
      return { success: true, data: parsed };
    } catch (err: any) {
      return { success: false, error: `Truncated function call JSON: ${err.message}` };
    }
  }
}
