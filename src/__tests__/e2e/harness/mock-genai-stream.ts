import { vi } from 'vitest';

export interface MockGenAIPart {
  text?: string;
  thought?: boolean;
  functionCall?: {
    name: string;
    args: Record<string, unknown>;
  };
}

export interface MockGenAICandidate {
  content: {
    parts: MockGenAIPart[];
    role?: string;
  };
  finishReason?: string;
}

export interface MockGenAIChunk {
  text?: string;
  candidates?: MockGenAICandidate[];
  thought?: string;
  functionCalls?: Array<{ name: string; args: Record<string, unknown> }>;
}

export interface MockGenAIClientOptions {
  shouldFail?: boolean;
  failError?: Error;
}

function buildFallbackParts(chunk: MockGenAIChunk): MockGenAIPart[] {
  if (chunk.thought) return [{ thought: true, text: chunk.thought }];
  if (chunk.text) return [{ text: chunk.text }];
  return [];
}

function normalizeStreamChunk(chunk: MockGenAIChunk) {
  return {
    text: chunk.text ?? '',
    candidates: chunk.candidates ?? [{ content: { parts: buildFallbackParts(chunk), role: 'model' } }],
  };
}

export class MockGenAIStreamBuilder {
  private chunks: MockGenAIChunk[] = [];
  private shouldFail = false;
  private failAfterChunks = -1;
  private failError: Error = new Error('Simulated GenAI stream failure');

  private pushPartChunk(part: MockGenAIPart, meta: Partial<MockGenAIChunk>): this {
    this.chunks.push({
      ...meta,
      candidates: [{ content: { parts: [part], role: 'model' } }],
    });
    return this;
  }

  /**
   * Appends reasoning/thought tokens (thinking mode).
   */
  addThought(thought: string): this {
    return this.pushPartChunk({ thought: true, text: thought }, { thought });
  }

  /**
   * Appends regular generated text chunk.
   */
  addText(text: string): this {
    return this.pushPartChunk({ text }, { text });
  }

  /**
   * Appends a function call / tool invocation part.
   */
  addFunctionCall(name: string, args: Record<string, unknown>): this {
    return this.pushPartChunk({ functionCall: { name, args } }, { functionCalls: [{ name, args }] });
  }

  /**
   * Configures the stream to abort with an error after yielding N chunks.
   */
  simulateError(error: Error, afterChunks = 0): this {
    this.shouldFail = true;
    this.failError = error;
    this.failAfterChunks = afterChunks;
    return this;
  }

  private checkStreamFailure(count: number): void {
    if (this.shouldFail && count >= this.failAfterChunks) {
      throw this.failError;
    }
  }

  /**
   * Converts the recorded chunks into an AsyncIterable compatible with @google/genai stream.
   */
  toAsyncIterable(): AsyncIterable<{ text?: string; candidates?: MockGenAICandidate[] }> {
    const builder = this;
    const chunks = this.chunks;

    return {
      async *[Symbol.asyncIterator]() {
        let count = 0;
        for (const chunk of chunks) {
          builder.checkStreamFailure(count);
          count++;
          yield normalizeStreamChunk(chunk);
        }
        builder.checkStreamFailure(count);
      },
    };
  }

  /**
   * Returns complete text aggregated across all text chunks.
   */
  getFullText(): string {
    return this.chunks.map((c) => c.text || '').join('');
  }

  /**
   * Returns all thoughts aggregated across all thought chunks.
   */
  getFullThoughts(): string[] {
    return this.chunks.filter((c) => c.thought).map((c) => c.thought as string);
  }

  /**
   * Returns all function calls in sequence.
   */
  getFunctionCalls(): Array<{ name: string; args: Record<string, unknown> }> {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    for (const chunk of this.chunks) {
      if (chunk.functionCalls) {
        calls.push(...chunk.functionCalls);
      }
    }
    return calls;
  }

  /**
   * Instantiates a mock GoogleGenAI client instance with generateContentStream and generateContent.
   */
  createMockClient() {
    const stream = this.toAsyncIterable();
    const fullText = this.getFullText();
    const functionCalls = this.getFunctionCalls();

    const generateContentStream = vi.fn().mockImplementation(async () => stream);
    const generateContent = vi.fn().mockImplementation(async () => {
      if (this.shouldFail) {
        throw this.failError;
      }
      return {
        text: fullText,
        candidates: [
          {
            content: {
              parts: [
                ...this.getFullThoughts().map((t) => ({ thought: true, text: t })),
                ...(fullText ? [{ text: fullText }] : []),
                ...functionCalls.map((fc) => ({ functionCall: fc })),
              ],
              role: 'model',
            },
          },
        ],
      };
    });

    return {
      models: {
        generateContentStream,
        generateContent,
      },
    };
  }
}
