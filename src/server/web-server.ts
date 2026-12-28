import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { describeError } from '../analysis/evidence';
import { sendJson } from './server';
import { analyzeTask, applyTask, openFix, restart, reviewFix, type StreamMessage, type StreamTask } from './web-actions';
import { copilotTask } from './web-copilot';
import { readLogs, readOptions, readStatus, readUsage, readWorkloads } from './web-data';
import { invalidInput, readJson, RequestError } from './web-request';
import {
  addCustomCheck, clearSettings, purgeCache, readCache, readCacheEntry, readSettings, removeCacheEntry, removeCustomCheck, removeProvider,
  saveNotifications, saveProvider, setChecks, setCouncil, setDefaultProvider,
} from './web-settings';

/** Options for the web app server. */
export interface WebServerOptions {
  port: number;
  /** Folder with the built browser files. */
  assets?: string;
}

/** A running web app server. */
export interface WebServer {
  port: number;
  /** Address that signs the browser in. */
  url: string;
  close: () => void;
}

type Asset = { type: string; body: Buffer };
type Reader = (query: URLSearchParams) => unknown;

const FONT = 'plus-jakarta-sans-latin-wght-normal.woff2';
const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  ['/' + FONT]: [FONT, 'font/woff2'],
};

const PAGE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; "
    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const READERS: Record<string, Reader> = {
  '/api/status': readStatus,
  '/api/workloads': readWorkloads,
  '/api/usage': readUsage,
  '/api/options': readOptions,
  '/api/logs': readLogs,
  '/api/settings': readSettings,
  '/api/cache': readCache,
  '/api/cache/entry': readCacheEntry,
};

/** Requests that change something. Each validates its own body. */
const ACTIONS: Record<string, (input: unknown) => unknown> = {
  '/api/restart': restart,
  '/api/fix': openFix,
  '/api/fix/review': reviewFix,
  '/api/settings/provider': saveProvider,
  '/api/settings/provider/default': setDefaultProvider,
  '/api/settings/provider/remove': removeProvider,
  '/api/settings/council': setCouncil,
  '/api/settings/checks': setChecks,
  '/api/settings/custom': addCustomCheck,
  '/api/settings/custom/remove': removeCustomCheck,
  '/api/settings/notifications': saveNotifications,
  '/api/settings/clear': clearSettings,
  '/api/cache/remove': removeCacheEntry,
  '/api/cache/purge': purgeCache,
};

/** Long requests. Each validates its body first, so invalid input still gets a normal error response. */
const STREAMS: Record<string, (input: unknown) => StreamTask> = {
  '/api/analyze': analyzeTask,
  '/api/fix/apply': applyTask,
  '/api/copilot': copilotTask,
};

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Finds the built browser files next to the bundle, or in dist when running from source. */
function assetFolder(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, 'web'), join(here, '..', '..', 'dist', 'web')].find(path => existsSync(join(path, 'index.html'))) ?? join(here, 'web');
}

/** Loads the fixed set of browser files. Request paths are never used to build a file path. */
function loadAssets(folder: string): Map<string, Asset> {
  try {
    return new Map(Object.entries(FILES).map(([path, [file, type]]) => [path, { type, body: readFileSync(join(folder, file)) }]));
  } catch {
    throw new Error('The web app files are missing from this installation. Reinstall KDM, or run npm run build in a source checkout.');
  }
}

/**
 * Accepts only requests addressed to this machine by name. A website that points its own
 * domain at 127.0.0.1 (DNS rebinding) sends that domain here.
 */
function isLocal({ headers: { host = '', origin } }: IncomingMessage): boolean {
  const name = host.replace(/:\d+$/, '');
  return LOCAL_HOSTS.has(name) && (origin === undefined || origin === 'http://' + host);
}

/** Compares digests, so the time taken reveals nothing about the token. */
function hasToken(req: IncomingMessage, token: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(req.headers.authorization ?? ''), digest('Bearer ' + token));
}

/** Sends a failure. Invalid input is the caller's fault. Anything unexpected came from a runtime. */
function sendFailure(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return void res.end();
  if (error instanceof ZodError) return sendJson(res, 400, { error: invalidInput(error) });
  if (error instanceof RequestError) return sendJson(res, error.status, { error: error.message });
  sendJson(res, 502, { error: describeError(error) });
}

/** Runs a task and streams its messages as one JSON object per line. */
async function streamTask(res: ServerResponse, task: StreamTask): Promise<void> {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  res.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8' });
  const send = (message: StreamMessage) => { if (!abort.signal.aborted) res.write(JSON.stringify(message) + '\n'); };
  try {
    await task(send, abort.signal);
  } catch (error) {
    send({ type: 'error', message: describeError(error) });
  }
  res.end();
}

/** Finds the handler for a path. Inherited names such as "constructor" are not paths. */
const handlerFor = <T>(handlers: Record<string, T>, path: string): T | undefined => Object.hasOwn(handlers, path) ? handlers[path] : undefined;

/** Answers an authenticated POST request. */
async function handlePost(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const stream = handlerFor(STREAMS, path);
  if (stream) return streamTask(res, stream(await readJson(req)));
  const action = handlerFor(ACTIONS, path);
  if (!action) return sendJson(res, 404, { error: 'Not found' });
  sendJson(res, 200, await action(await readJson(req)));
}

/** Answers an authenticated API request. */
async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method === 'POST') return handlePost(req, res, url.pathname);
  const read = handlerFor(READERS, url.pathname);
  if (req.method !== 'GET' || !read) return sendJson(res, 404, { error: 'Not found' });
  sendJson(res, 200, await read(url.searchParams));
}

/** Sends one of the browser files. They hold no cluster data, so they need no token. */
function sendAsset(res: ServerResponse, asset?: Asset): void {
  if (!asset) return sendJson(res, 404, { error: 'Not found' });
  res.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': asset.type });
  res.end(asset.body);
}

/** Creates the request handler for one server and its token. */
function createHandler(assets: Map<string, Asset>, token: string) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (!isLocal(req)) return sendJson(res, 403, { error: 'Forbidden' });
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (!url) return sendJson(res, 400, { error: 'Invalid address' });
    if (!url.pathname.startsWith('/api/')) return sendAsset(res, req.method === 'GET' ? assets.get(url.pathname) : undefined);
    if (!hasToken(req, token)) return sendJson(res, 401, { error: 'Open the link printed by kdm web.' });
    handleApi(req, res, url).catch(error => sendFailure(res, error));
  };
}

/**
 * Starts the web app on this machine only. Each start creates a new access token.
 * @param options Port and optional browser file folder.
 * @returns The running server and the address that opens it.
 */
export async function createWebServer({ port, assets = assetFolder() }: WebServerOptions): Promise<WebServer> {
  const token = randomBytes(32).toString('base64url');
  const server = createServer(createHandler(loadAssets(assets), token));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    // Browsers keep the part after # to themselves, so the token stays out of request logs.
    url: `http://127.0.0.1:${address.port}/#token=${token}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
