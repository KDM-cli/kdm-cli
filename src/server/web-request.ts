import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ZodError } from 'zod';
import { PAYLOAD_TOO_LARGE, readBody } from './server';

/** A request that KDM refuses, with the HTTP status and a message for the user. */
export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Describes the first problem in a request, including the field it belongs to. */
export function invalidInput({ issues: [issue] }: ZodError): string {
  return [issue?.path.join('.'), issue?.message ?? 'Invalid request'].filter(Boolean).join(': ');
}

/**
 * Reads a JSON body. Requiring the JSON type also stops plain HTML forms on other websites.
 * @param req Incoming request.
 * @returns The parsed body, still to be validated.
 */
export async function readJson(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'application/json required');
  }
  try {
    return JSON.parse(await readBody(req) || '{}');
  } catch (error) {
    const { message } = error as Error;
    throw new RequestError(message === PAYLOAD_TOO_LARGE ? 413 : 400, message);
  }
}

/** Keeps the latest values in memory under ids that cannot be guessed. The browser only holds the id. */
export class Recent<T> {
  private readonly items = new Map<string, T>();

  /**
   * @param limit Number of values to keep.
   * @param missing Message for an id that is unknown or was dropped.
   */
  constructor(private readonly limit: number, private readonly missing: string) {}

  /** Stores a value and returns its id. The oldest value is dropped when the limit is reached. */
  add(value: T): string {
    const id = randomUUID();
    this.items.set(id, value);
    if (this.items.size > this.limit) this.delete(this.items.keys().next().value!);
    return id;
  }

  /** Returns a stored value, or refuses the request. */
  get(id: string): T {
    const value = this.items.get(id);
    if (value === undefined) throw new RequestError(410, this.missing);
    return value;
  }

  /** Forgets a value. */
  delete(id: string): void {
    this.items.delete(id);
  }
}
