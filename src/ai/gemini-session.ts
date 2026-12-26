import type { GenerateContentResponse, Part } from '@google/genai';
import { DEFAULT_MODELS, acceptsSampling } from './models';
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
  return tools.every((tool) => typeof tool?.name === 'string')
    ? [{ functionDeclarations: tools }]
    : tools;
}

export type ContentPart = Part;

export interface SessionContent {
  role: 'user' | 'model';
  parts: ContentPart[];
}

function extractChunkParts(chunk: GenerateContentResponse): ContentPart[] {
  const candidate = chunk.candidates?.[0];
  const parts: ContentPart[] = [...(candidate?.content?.parts ?? [])];
  if (!parts.length && chunk.text) {
    parts.push({ text: chunk.text });
  }
  if (!parts.some((part) => part.functionCall) && chunk.functionCalls) {
    parts.push(...chunk.functionCalls.map((functionCall) => ({ functionCall })));
  }
  return parts;
}

function toFunctionCallPart(part: ContentPart): FunctionCallPart | null {
  if (!part.functionCall) return null;
  const { name = '', args = {}, id } = part.functionCall;
  return { name, args, id };
}

function collectPartsDelta(parts: ContentPart[]) {
  const textParts: string[] = [];
  const thoughts: string[] = [];
  const calls: FunctionCallPart[] = [];

  for (const part of parts) {
    if (part.text) {
      (part.thought ? thoughts : textParts).push(part.text);
    }
    const call = toFunctionCallPart(part);
    if (call) calls.push(call);
  }
  return { textParts, thoughts, calls };
}

export function parseGeminiChunk(chunk: GenerateContentResponse) {
  const parts = extractChunkParts(chunk);
  const { textParts, thoughts, calls } = collectPartsDelta(parts);
  const text = textParts.join('');
  const thought = thoughts.join('');
  const event: StreamChunk = {
    text: text || undefined,
    thought: thought || undefined,
    isThought: Boolean(thought),
    functionCalls: calls.length ? calls : undefined,
    finishReason: chunk.candidates?.[0]?.finishReason,
    parts: parts.length ? parts : undefined,
  };
  return { parts, calls, text, textParts, thoughts, event };
}

function notifyChunkDelta(delta: ReturnType<typeof parseGeminiChunk>, options?: SendMessageOptions): void {
  if (!options) return;
  if (options.onText) delta.textParts.forEach((part) => options.onText?.(part));
  if (options.onThought) delta.thoughts.forEach((part) => options.onThought?.(part));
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
    const opts = options ?? {};
    this.client = client;
    this.model = opts.model ?? DEFAULT_MODELS['google-genai'];
    this.systemInstruction = opts.systemInstruction;
    this.temperature = opts.temperature ?? 0.7;
    this.thinkingConfig = opts.thinkingConfig;
    this.tools = normalizeTools(opts.tools);
    this.toolHandler = opts.toolHandler;
    this.maxToolRoundtrips = opts.maxToolRoundtrips ?? 10;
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
    message: string,
    options?: SendMessageOptions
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
        notifyChunkDelta(delta, options);
        yield delta.event;
      }

      this.history.push({ role: 'model', parts });
      if (!functionCalls.length || !this.toolHandler) break;
      const responses = await this.runTools(this.toolHandler, functionCalls, options);
      this.history.push({ role: 'user', parts: responses });
    }

    return { text, thoughts, functionCalls, history: this.getHistory() };
  }

  private openStream(options?: SendMessageOptions): Promise<AsyncIterable<GenerateContentResponse>> {
    const opts = options ?? {};
    return this.client.models.generateContentStream({
      model: this.model,
      contents: this.history,
      config: {
        systemInstruction: this.systemInstruction,
        ...(acceptsSampling(this.model) && { temperature: this.temperature }),
        thinkingConfig: opts.thinkingConfig ?? this.thinkingConfig,
        tools: this.tools,
        abortSignal: opts.abortSignal,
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
      const result = await this.invokeSingleTool(handler, call);
      options?.onToolResult?.(call.name, result);
      responses.push({ functionResponse: { name: call.name, response: result, id: call.id } });
    }
    return responses;
  }

  private async invokeSingleTool(
    handler: NonNullable<GeminiSessionOptions['toolHandler']>,
    call: FunctionCallPart
  ): Promise<Record<string, unknown>> {
    try {
      return await handler(call.name, call.args);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
}
