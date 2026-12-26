import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, generationSettings, trimBase } from './models';

/**
 * AI client implementation for IBM watsonx.ai.
 */
export class IBMWatsonxAIClient implements AIClient {
  readonly name = 'ibm-watsonx';
  private baseUrl = '';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;
  private projectId = '';

  /**
   * Configures the IBM watsonx client with API credentials and project details.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.baseUrl = trimBase(config.baseUrl, 'https://us-south.ml.cloud.ibm.com');
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS['ibm-watsonx'];
    this.config = config;
    this.projectId = config.customHeaders?.['X-Project-Id'] ?? '';
  }

  /**
   * Sends a text generation request to IBM watsonx.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string): Promise<string> {
    const url = `${this.baseUrl}/ml/v1/text/generation?version=2024-03-14`;
    const { temperature, topP, topK, maxTokens } = generationSettings(this.config, this.model);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`, ...this.config.customHeaders },
      body: JSON.stringify({
        model_id: this.model,
        input: prompt,
        project_id: this.projectId,
        parameters: {
          // Greedy decoding is the service default and ignores the sampling settings.
          decoding_method: temperature ? 'sample' : 'greedy',
          temperature: temperature || undefined, top_p: topP, top_k: topK, max_new_tokens: maxTokens ?? 1024,
        },
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('IBM watsonx', response);
    }
    const data = await response.json() as any;
    return answerText('IBM watsonx', data.results?.[0]?.generated_text, data.results?.[0]?.stop_reason);
  }
}
