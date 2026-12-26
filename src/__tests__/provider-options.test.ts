import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmazonBedrockAIClient } from '../ai/amazon-bedrock';
import { AnthropicAIClient } from '../ai/anthropic';
import { AzureOpenAIClient } from '../ai/azure-openai';
import { CohereAIClient } from '../ai/cohere';
import { GoogleGeminiAIClient } from '../ai/google-gemini';
import { GoogleVertexAIClient } from '../ai/google-vertex';
import { GroqAIClient } from '../ai/groq';
import { HuggingFaceAIClient } from '../ai/huggingface';
import { IBMWatsonxAIClient } from '../ai/ibm-watsonx';
import { acceptsSampling } from '../ai/models';
import { OCIGenAIClient } from '../ai/oci-genai';
import { OpenAIAIClient } from '../ai/openai';

const options = { temperature: 0.2, topP: 0.8, topK: 7, maxTokens: 99 };

async function send(Client: any, config: object, reply: unknown = {}) {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => reply } as Response);
  const client = new Client();
  await client.configure({ name: 'x', password: 'k', baseUrl: 'http://host/', ...options, ...config });
  const text = await client.getCompletion('hi');
  const [url, init] = fetchSpy.mock.calls[0] as [string, any];
  return { text, url, body: JSON.parse(init.body), headers: init.headers };
}

afterEach(() => vi.restoreAllMocks());

describe('provider options', () => {
  it.each([
    ['groq', GroqAIClient, (b: any) => [b.temperature, b.top_p, b.max_tokens], [0.2, 0.8, 99]],
    ['azure', AzureOpenAIClient, (b: any) => [b.temperature, b.top_p, b.max_tokens], [0.2, 0.8, 99]],
    ['huggingface', HuggingFaceAIClient, (b: any) => [b.temperature, b.top_p, b.max_tokens], [0.2, 0.8, 99]],
    ['cohere', CohereAIClient, (b: any) => [b.temperature, b.p, b.k, b.max_tokens], [0.2, 0.8, 7, 99]],
    ['gemini', GoogleGeminiAIClient, (b: any) => b.generationConfig, { temperature: 0.2, topP: 0.8, topK: 7, maxOutputTokens: 99 }],
    ['vertex', GoogleVertexAIClient, (b: any) => b.generationConfig, { temperature: 0.2, topP: 0.8, topK: 7, maxOutputTokens: 99 }],
    ['bedrock', AmazonBedrockAIClient, (b: any) => b.inferenceConfig, { topP: 0.8, maxTokens: 99 }],
    ['watsonx', IBMWatsonxAIClient, (b: any) => b.parameters, { decoding_method: 'sample', temperature: 0.2, top_p: 0.8, top_k: 7, max_new_tokens: 99 }],
    ['oci', OCIGenAIClient, (b: any) => b.chatRequest.messages[0].content[0].text + b.chatRequest.maxTokens, 'hi99'],
  ])('sends the configured settings and headers to %s', async (_, Client, pick, expected) => {
    const { body, headers, url } = await send(Client, { model: 'some-model', customHeaders: { 'X-Team': 'sre' } });
    expect(pick(body)).toEqual(expected);
    expect(headers['X-Team']).toBe('sre');
    expect(url).toMatch(/^http:\/\/host\/[^/]/);
  });

  it('sends one of temperature and top_p to Claude models that accept them', async () => {
    const { body } = await send(AnthropicAIClient, { model: 'claude-haiku-4-5' });
    expect(body).toMatchObject({ top_p: 0.8, top_k: 7, max_tokens: 99 });
    expect(body).not.toHaveProperty('temperature');
  });

  it('omits sampling settings for models that reject them', async () => {
    const claude = await send(AnthropicAIClient, { model: '', maxTokens: undefined });
    expect(Object.keys(claude.body).sort()).toEqual(['max_tokens', 'messages', 'model']);
    expect(claude.body.max_tokens).toBe(16000);
    vi.restoreAllMocks();
    const gpt = await send(OpenAIAIClient, { model: '' });
    expect(Object.keys(gpt.body).sort()).toEqual(['max_completion_tokens', 'messages', 'model']);
  });

  it.each([
    ['claude-3-5-sonnet-latest', true], ['anthropic.claude-v2', true], ['claude-sonnet-4-20250514', true], ['claude-opus-4-6', true],
    ['claude-opus-4-7', false], ['claude-sonnet-5-6', false], ['us.anthropic.claude-opus-5-6', false],
    ['gemini-2.5-flash', true], ['gemini-3.5-flash', true], ['gemini-3.8-flash', false], ['gemini-4-carbon', false],
    ['gpt-4o', true], ['gpt-6-luna', false], ['o3-mini', false], ['openai/gpt-oss-120b', true], ['llama3.1', true],
  ])('knows whether %s accepts sampling settings', (model, expected) => {
    expect(acceptsSampling(model)).toBe(expected);
  });

  it('returns every text part and skips thinking', async () => {
    const claude = await send(AnthropicAIClient, {}, { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }] });
    expect(claude.text).toBe('ab');
    vi.restoreAllMocks();
    const gemini = await send(GoogleGeminiAIClient, {}, { candidates: [{ content: { parts: [{ text: 'plan', thought: true }, { text: 'a' }, { text: 'b' }] } }] });
    expect(gemini.text).toBe('ab');
  });

  it('explains an empty reply that hit the token limit', async () => {
    await expect(send(AnthropicAIClient, {}, { content: [], stop_reason: 'max_tokens' })).rejects.toThrow('output token limit');
    vi.restoreAllMocks();
    await expect(send(AnthropicAIClient, {}, { content: [], stop_reason: 'refusal' })).rejects.toThrow('declined');
  });
});
