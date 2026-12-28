/** Every AI backend that KDM can use, with the name shown to users. */
export const BACKENDS: Record<string, string> = {
  openai: 'OpenAI',
  ollama: 'Ollama',
  anthropic: 'Anthropic',
  noop: 'Noop',
  customrest: 'Custom REST',
  'azure-openai': 'Azure OpenAI',
  cohere: 'Cohere',
  'google-gemini': 'Gemini',
  'google-vertex': 'Google Vertex',
  'amazon-bedrock': 'Amazon Bedrock',
  huggingface: 'HuggingFace',
  groq: 'Groq',
  'ibm-watsonx': 'IBM WatsonX',
  'oci-genai': 'OCI GenAI',
};
