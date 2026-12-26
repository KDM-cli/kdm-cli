import { AIClient } from './types';
import { OpenAIAIClient } from './openai';
import { AnthropicAIClient } from './anthropic';
import { OllamaAIClient } from './ollama';
import { CustomRestAIClient } from './custom-rest';
import { NoopAIClient } from './noop';
import { AzureOpenAIClient } from './azure-openai';
import { CohereAIClient } from './cohere';
import { GoogleGeminiAIClient } from './google-gemini';
import { GoogleGenAIClient } from './google-genai';
import { GoogleVertexAIClient } from './google-vertex';
import { AmazonBedrockAIClient } from './amazon-bedrock';
import { HuggingFaceAIClient } from './huggingface';
import { GroqAIClient } from './groq';
import { IBMWatsonxAIClient } from './ibm-watsonx';
import { OCIGenAIClient } from './oci-genai';
import { getAIConfig } from '../config/store';
import { DEFAULT_MODELS, spendsTokensThinking } from './models';

const CLIENT_MAPPING: Record<string, new () => AIClient> = {
  openai: OpenAIAIClient,
  anthropic: AnthropicAIClient,
  ollama: OllamaAIClient,
  customrest: CustomRestAIClient,
  'custom-rest': CustomRestAIClient,
  noop: NoopAIClient,
  'azure-openai': AzureOpenAIClient,
  azureopenai: AzureOpenAIClient,
  cohere: CohereAIClient,
  'google-gemini': GoogleGeminiAIClient,
  googlegemini: GoogleGeminiAIClient,
  'google-genai': GoogleGenAIClient,
  googlegenai: GoogleGenAIClient,
  gemini: GoogleGenAIClient,
  'google-vertex': GoogleVertexAIClient,
  googlevertex: GoogleVertexAIClient,
  vertex: GoogleVertexAIClient,
  'amazon-bedrock': AmazonBedrockAIClient,
  amazonbedrock: AmazonBedrockAIClient,
  bedrock: AmazonBedrockAIClient,
  huggingface: HuggingFaceAIClient,
  'hugging-face': HuggingFaceAIClient,
  groq: GroqAIClient,
  'ibm-watsonx': IBMWatsonxAIClient,
  ibmwatsonx: IBMWatsonxAIClient,
  watsonx: IBMWatsonxAIClient,
  'oci-genai': OCIGenAIClient,
  ocigenai: OCIGenAIClient,
};

/**
 * Looks up stored provider settings, including compatible Gemini aliases.
 * @param backendName The name of the AI provider backend (e.g. 'openai', 'ollama').
 */
export function resolveAIProviderConfig(backendName: string) {
  const aiConfig = getAIConfig();
  const lower = backendName.toLowerCase();

  let providerConfig = aiConfig.providers.find(
    (p) => p.name.toLowerCase() === lower,
  );

  if (!providerConfig && ['gemini', 'google-genai', 'googlegenai'].includes(lower)) {
    providerConfig = aiConfig.providers.find(
      (p) =>
        p.name.toLowerCase() === 'google-genai' ||
        p.name.toLowerCase() === 'googlegenai' ||
        p.name.toLowerCase() === 'gemini' ||
        p.name.toLowerCase() === 'google-gemini',
    );
  }
  return providerConfig;
}

export async function createAIClient(
  backendName: string,
  model?: string,
  headers?: Record<string, string>,
  defaults?: { maxTokens: number; temperature: number },
): Promise<AIClient> {
  const ClientClass = CLIENT_MAPPING[backendName.toLowerCase()];
  if (!ClientClass) {
    throw new Error(`Unsupported AI provider: ${backendName}`);
  }

  const client = new ClientClass();
  const activeConfig = resolveAIProviderConfig(backendName) || { name: backendName, model: '' };
  const resolvedModel = model || activeConfig.model || DEFAULT_MODELS[client.name] || '';
  await client.configure({
    ...activeConfig,
    model: model || activeConfig.model,
    customHeaders: { ...activeConfig.customHeaders, ...headers },
    maxTokens: activeConfig.maxTokens ?? (spendsTokensThinking(resolvedModel) ? undefined : defaults?.maxTokens),
    temperature: activeConfig.temperature ?? defaults?.temperature,
  });
  return client;
}
