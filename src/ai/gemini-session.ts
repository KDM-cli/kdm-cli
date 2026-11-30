import type { GenerateContentResponse, Part } from '@google/genai';
import {
  FunctionCallPart,
  GeminiSessionOptions,
  SendMessageOptions,
  SessionMessageResponse,
  StreamChunk,
  ThinkingConfig,
} from './types';

export type {
  FunctionCallPart,
  GeminiSessionOptions,
  SendMessageOptions,
  SessionMessageResponse,
  StreamChunk,
  ThinkingConfig,
};

export function normalizeTools(tools?: any[]): any[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.every(tool => typeof tool?.name === 'string')
    ? [{ functionDeclarations: tools }]
    : tools;
}

export type ContentPart = Part;

export interface SessionContent {
  role: 'user' | 'model';
  parts: ContentPart[];
}

export class GeminiSession {
  private client: any;
  private model: string;
  private history: SessionContent[] = [];
  private systemInstruction?: string;
  private temperature: number;
  private thinkingConfig?: ThinkingConfig;
  private tools?: any[];
  private toolHandler?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  private maxToolRoundtrips: number;

  constructor(client: any, options?: GeminiSessionOptions) {
    this.client = client;
    this.model = options?.model ?? 'gemini-2.0-flash';
    this.systemInstruction = options?.systemInstruction;
    this.temperature = options?.temperature ?? 0.7;
    this.thinkingConfig = options?.thinkingConfig;
    this.tools = normalizeTools(options?.tools);
    this.toolHandler = options?.toolHandler;
    this.maxToolRoundtrips = options?.maxToolRoundtrips ?? 10;
  }

  getHistory(): SessionContent[] {
    return JSON.parse(JSON.stringify(this.history));
  }

  setHistory(history: SessionContent[]): void {
    this.history = JSON.parse(JSON.stringify(history));
  }

  clearHistory(): void {
    this.history = [];
  }

  async sendMessage(message: string, options?: SendMessageOptions): Promise<SessionMessageResponse> {
    const turn = this.streamTurn(message, options);
    let next = await turn.next();
    while (!next.done) next = await turn.next();
    return next.value;
  }

  sendMessageStream(message: string, options?: SendMessageOptions): AsyncIterable<StreamChunk> {
    return this.streamTurn(message, options);
  }

  private async *streamTurn(
    message: string, options?: SendMessageOptions
  ): AsyncGenerator<StreamChunk, SessionMessageResponse> {
    this.history.push({ role: 'user', parts: [{ text: message }] });
    let text = '';
    const thoughts: string[] = [];
    let functionCalls: FunctionCallPart[] = [];

    for (let round = 0; round < this.maxToolRoundtrips; round++) {
      text = '';
      functionCalls = [];
      const parts: ContentPart[] = [];
      const stream = await this.openStream(options);

      for await (const chunk of stream) {
        const delta = parseGeminiChunk(chunk);
        parts.push(...delta.parts);
        functionCalls.push(...delta.calls);
        text += delta.text;
        thoughts.push(...delta.thoughts);
        delta.textParts.forEach(part => options?.onText?.(part));
        delta.thoughts.forEach(part => options?.onThought?.(part));
        yield delta.event;
      }

      this.history.push({ role: 'model', parts });
      if (functionCalls.length === 0 || !this.toolHandler) break;
      const responses = await this.runTools(this.toolHandler, functionCalls, options);
      this.history.push({ role: 'user', parts: responses });
    }

    return { text, thoughts, functionCalls, history: this.getHistory() };
  }

  private openStream(options?: SendMessageOptions): Promise<AsyncIterable<GenerateContentResponse>> {
    return this.client.models.generateContentStream({
      model: this.model,
      contents: this.history,
      config: {
        systemInstruction: this.systemInstruction,
        temperature: this.temperature,
        thinkingConfig: options?.thinkingConfig ?? this.thinkingConfig,
        tools: this.tools,
        abortSignal: options?.abortSignal,
      },
    });
  }

  private async runTools(
    handler: NonNullable<GeminiSessionOptions['toolHandler']>,
    calls: FunctionCallPart[],
    options?: SendMessageOptions
  ): Promise<ContentPart[]> {
    const responses: ContentPart[] = [];
    for (const call of calls) {
      options?.onToolCall?.(call);
      let result: Record<string, unknown>;
      try {
        result = await handler(call.name, call.args);
      } catch (error) {
        result = { error: error instanceof Error ? error.message : String(error) };
      }
      options?.onToolResult?.(call.name, result);
      responses.push({ functionResponse: { name: call.name, response: result, id: call.id } });
    }
    return responses;
  }
}

export function parseGeminiChunk(chunk: GenerateContentResponse) {
  const candidate = chunk.candidates?.[0];
  const parts: ContentPart[] = [...(candidate?.content?.parts ?? [])];
  if (!parts.length && chunk.text) parts.push({ text: chunk.text });
  if (!parts.some(part => part.functionCall)) {
    parts.push(...(chunk.functionCalls ?? []).map(functionCall => ({ functionCall })));
  }

  const textParts: string[] = [];
  const thoughts: string[] = [];
  const calls: FunctionCallPart[] = [];
  for (const part of parts) {
    if (part.text) (part.thought ? thoughts : textParts).push(part.text);
    if (part.functionCall) {
      const { name = '', args = {}, id } = part.functionCall;
      calls.push({ name, args, id });
    }
  }
  const text = textParts.join('');
  const thought = thoughts.join('');
  const event: StreamChunk = {
    text: text || undefined,
    thought: thought || undefined,
    isThought: Boolean(thought),
    functionCalls: calls.length ? calls : undefined,
    finishReason: candidate?.finishReason,
  };
  return { parts, calls, text, textParts, thoughts, event };
}
