import type { StreamMessage } from '../server/web-actions';

const KEY = 'kdm-token';

/** A request that KDM answered with an error. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * Moves the access token from the launch link to this tab's storage, so it leaves the address bar.
 * Returns whether the address held a token.
 */
export function acceptLaunchLink(): boolean {
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (!token) return false;
  sessionStorage.setItem(KEY, token);
  history.replaceState(null, '', location.pathname);
  return true;
}

/** Sends a request with this tab's token and turns failures into readable errors. */
async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = { ...init.headers, Authorization: 'Bearer ' + (sessionStorage.getItem(KEY) ?? '') };
  const response = await fetch(path, { ...init, headers }).catch((error: Error) => {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('KDM is not responding. If you stopped it, run kdm web again.', 0);
  });
  if (response.ok) return response;
  const body = await response.json().catch(() => ({})) as { error?: string };
  throw new ApiError(body.error ?? 'Request failed (' + response.status + ')', response.status);
}

/** Reads JSON from the API. */
export async function getJson<T>(path: string, signal: AbortSignal): Promise<T> {
  return (await request(path, { signal })).json() as Promise<T>;
}

/** Splits a stream of text chunks into complete lines. */
export async function* readLines(chunks: AsyncIterable<string>): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of chunks) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    yield* lines.filter(Boolean);
  }
  if (rest) yield rest;
}

/** Reads a response body as text chunks. Safari cannot iterate a stream directly. */
async function* textChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  for (let part = await reader.read(); !part.done; part = await reader.read()) yield decoder.decode(part.value, { stream: true });
}

/** Sends JSON to the API. */
const post = (path: string, body: object, signal?: AbortSignal) =>
  request(path, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Asks KDM to do something and returns its answer. */
export async function postJson<T>(path: string, body: object): Promise<T> {
  return (await post(path, body)).json() as Promise<T>;
}

/** Starts a long request and yields its messages. Aborting the signal cancels it. */
export async function* stream(path: string, body: object, signal: AbortSignal): AsyncGenerator<StreamMessage> {
  const response = await post(path, body, signal);
  for await (const line of readLines(textChunks(response.body!))) yield JSON.parse(line) as StreamMessage;
}
