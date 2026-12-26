import type { TokenUsage } from './types';
import { AIClient, ProviderHttpError } from './types';
import { AIProviderConfig } from '../config/schema';
import { DEFAULT_MODELS, answerText, generationSettings, joinText, trimBase } from './models';

/**
 * AI client implementation for Amazon Bedrock.
 */
export class AmazonBedrockAIClient implements AIClient {
  readonly name = 'amazon-bedrock';
  private baseUrl = '';
  private apiKey = '';
  private model = '';
  private config!: AIProviderConfig;

  /**
   * Configures the Amazon Bedrock client with endpoint and credentials.
   * @param config The provider configuration.
   */
  async configure(config: AIProviderConfig): Promise<void> {
    this.baseUrl = trimBase(config.baseUrl, 'https://bedrock-runtime.us-east-1.amazonaws.com');
    this.apiKey = config.password ?? '';
    this.model = config.model || DEFAULT_MODELS['amazon-bedrock'];
    this.config = config;
  }

  /**
   * Sends a Converse request, whose body is the same for every Bedrock model family.
   * Converse has no common top-k setting.
   * @param prompt The string prompt.
   * @returns AI-generated response text.
   */
  async getCompletion(prompt: string, onUsage?: (usage: TokenUsage) => void): Promise<string> {
    const url = `${this.baseUrl}/model/${encodeURIComponent(this.model)}/converse`;
    const { temperature, topP, maxTokens } = generationSettings(this.config, this.model);
    // Some Claude models reject temperature together with top-p. An explicit top-p wins.
    const nucleus = topP !== undefined && topP !== 1;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`, ...this.config.customHeaders },
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens, temperature: nucleus ? undefined : temperature, topP: nucleus ? topP : undefined },
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError('Amazon Bedrock', response);
    }
    const data = await response.json() as any;
    onUsage?.({ input: data.usage?.inputTokens, output: data.usage?.outputTokens, total: data.usage?.totalTokens });
    return answerText('Amazon Bedrock', joinText(data.output?.message?.content), data.stopReason);
  }
}
