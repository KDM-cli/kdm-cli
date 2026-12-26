import type { AIProviderConfig } from '../config/schema';

/** Models used when a provider is added without `--model`. Keep these on models the vendor still serves. */
export const DEFAULT_MODELS: Record<string, string> = {
  openai: 'gpt-6-luna',
  anthropic: 'claude-sonnet-5-6',
  ollama: 'llama3.1',
  // Azure addresses a deployment by the name its owner chose, so this is only a guess.
  'azure-openai': 'gpt-4',
  cohere: 'command-a-03-2025',
  'google-genai': 'gemini-3.8-flash',
  'google-gemini': 'gemini-3.8-flash',
  'google-vertex': 'gemini-3.8-flash',
  'amazon-bedrock': 'global.anthropic.claude-sonnet-5-6',
  huggingface: 'openai/gpt-oss-120b',
  groq: 'openai/gpt-oss-120b',
  'ibm-watsonx': 'ibm/granite-4-h-small',
  'oci-genai': 'cohere.command-a-03-2025',
};

/** OpenAI models that only take max_completion_tokens and reject sampling settings. */
const openAIReasoning = (model: string) => /^(?:gpt-(?:[5-9]|\d\d)|o\d)/i.test(model);

/** Newer hosted models answer HTTP 400 when a request carries temperature, top_p or top_k. */
export function acceptsSampling(model: string): boolean {
  if (openAIReasoning(model)) return false;
  const gemini = /gemini-(\d+)(?:\.(\d+))?/i.exec(model);
  if (gemini) return Number(gemini[1]) < 3 || (gemini[1] === '3' && Number(gemini[2] ?? 0) < 6);
  if (!/claude/i.test(model)) return true;
  if (/claude-(?:v?[123](?:\b|[-.:])|instant)/i.test(model)) return true;
  // A short number after the 4 is a minor version. A long one is a release date.
  const claude4 = /claude-(?:opus|sonnet|haiku)-4(?:-(\d+))?/i.exec(model);
  return Boolean(claude4) && (!claude4![1] || claude4![1].length > 2 || Number(claude4![1]) <= 6);
}

/** Thinking counts towards the output limit, so a limit sized for the answer alone can leave no answer. */
export const spendsTokensThinking = (model: string): boolean =>
  !acceptsSampling(model) || /gpt-oss|gemini-(?:2\.5|[3-9])/i.test(model);

export interface GenerationSettings { temperature?: number; topP?: number; topK?: number; maxTokens?: number }

/** The configured settings that this model accepts. Unset ones are left to the provider. */
export function generationSettings(config: AIProviderConfig, model: string): GenerationSettings {
  if (!acceptsSampling(model)) return { maxTokens: config.maxTokens };
  return {
    temperature: config.temperature ?? 0.7,
    topP: config.topP,
    topK: config.topK,
    maxTokens: config.maxTokens,
  };
}

/** Settings in the form used by OpenAI-compatible chat completion endpoints. */
export function chatSettings(config: AIProviderConfig, model: string) {
  const { temperature, topP, maxTokens } = generationSettings(config, model);
  return {
    temperature,
    top_p: topP,
    ...(openAIReasoning(model) ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
  };
}

/** Joins every text part of a reply. Thinking parts are not part of the answer. */
export function joinText(parts: unknown): string {
  if (!Array.isArray(parts)) return '';
  return parts.filter(part => typeof part?.text === 'string' && !part.thought).map(part => part.text).join('');
}

/** An empty reply is explained when the provider says why it stopped. */
export function answerText(provider: string, text: string | null | undefined, stopReason?: string): string {
  if (text) return text;
  if (/^(max_tokens|length|max_output_tokens)$/i.test(stopReason ?? '')) {
    throw new Error(`${provider} reached the output token limit before answering. Raise it with "kdm auth update <backend> --maxtokens <n>"`);
  }
  if (/^(refusal|safety|content_filter|content_filtered)$/i.test(stopReason ?? '')) {
    throw new Error(`${provider} declined to answer this request`);
  }
  return '';
}

/** Removes trailing slashes so paths can be appended. */
export const trimBase = (configured: string | undefined, fallback: string): string =>
  (configured || fallback).replace(/\/+$/, '');
