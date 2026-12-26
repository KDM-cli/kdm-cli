import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, generationSettings, joinText, trimBase } from './models';

/**
 * AI client implementation for Oracle Cloud Infrastructure Generative AI.
 */
export class OCIGenAIClient implements AIClient {
  readonly name = 'oci-genai';
  private baseUrl = '';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;
  private compartmentId = '';

  /**
   * Configures the OCI Generative AI client with endpoint and credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.baseUrl = trimBase(config.baseUrl, 'https://inference.generativeai.us-chicago-1.oci.oraclecloud.com');
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS['oci-genai'];
    this.config = config;
    this.compartmentId = config.customHeaders?.['X-Compartment-Id'] ?? '';
  }

  /**
   * Sends a chat request to OCI Generative AI. The models that supported generateText are retired.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string): Promise<string> {
    const url = `${this.baseUrl}/20231130/actions/chat`;
    const settings = { ...generationSettings(this.config, this.model), isStream: false };
    const chatRequest = this.model.startsWith('cohere.')
      ? { apiFormat: 'COHERE', message: prompt, ...settings }
      : { apiFormat: 'GENERIC', messages: [{ role: 'USER', content: [{ type: 'TEXT', text: prompt }] }], ...settings };
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`, ...this.config.customHeaders },
      body: JSON.stringify({
        compartmentId: this.compartmentId,
        servingMode: { servingType: 'ON_DEMAND', modelId: this.model },
        chatRequest,
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('OCI GenAI', response);
    }
    const data = await response.json() as any;
    const reply = data.chatResponse;
    const choice = reply?.choices?.[0];
    return answerText('OCI GenAI', reply?.text ?? joinText(choice?.message?.content), reply?.finishReason ?? choice?.finishReason);
  }
}
