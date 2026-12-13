import { AsyncLocalStorage } from 'node:async_hooks';

// Generated clients share authentication middleware across concurrent calls.
export const transportSignal = new AsyncLocalStorage<AbortSignal>();

export async function interruptible<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let rejectAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(signal.reason);
    signal.addEventListener('abort', rejectAbort, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener('abort', rejectAbort);
  }
}
