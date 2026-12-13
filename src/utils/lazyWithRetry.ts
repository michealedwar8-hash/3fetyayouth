import React, { lazy } from 'react';

const CHUNK_RELOAD_KEY = 'three_youths_chunk_reload_ts';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isDynamicImportError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
      ? error
      : '';
  const lower = msg.toLowerCase();
  return (
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed') ||
    lower.includes('error loading dynamically imported module') ||
    lower.includes('chunkloaderror') ||
    lower.includes('loading chunk') ||
    lower.includes('loading css chunk') ||
    lower.includes('dynamically imported module')
  );
}

function triggerSingleShotReloadIfAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const lastTs = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    const now = Date.now();
    if (!lastTs || now - lastTs > CHUNK_RELOAD_COOLDOWN_MS) {
      sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    // sessionStorage blocked; let ErrorBoundary handle gracefully
  }
  return false;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drop-in replacement for React.lazy() that automatically retries transient
 * network / dev-server hiccups (3 attempts) and performs a single safe reload
 * on stale deployed chunk hashes instead of crashing the React tree.
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    const retryDelays = [350, 800, 1500];
    let lastError: unknown;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const mod = await importer();
        // Clear reload guard on successful module load
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.removeItem(CHUNK_RELOAD_KEY);
          }
        } catch {}
        return mod;
      } catch (err) {
        lastError = err;
        if (attempt < retryDelays.length) {
          await wait(retryDelays[attempt]);
          continue;
        }
      }
    }

    if (isDynamicImportError(lastError) && triggerSingleShotReloadIfAllowed()) {
      // Keep Suspense fallback visible while the browser reloads cleanly
      return new Promise<{ default: T }>(() => {});
    }

    throw lastError;
  });
}

let preloadHandlerInstalled = false;

/**
 * Registers Vite's official `vite:preloadError` listener so stale chunk
 * preload failures recover silently without an unhandled error.
 */
export function installVitePreloadErrorHandler(): void {
  if (preloadHandlerInstalled || typeof window === 'undefined') return;
  preloadHandlerInstalled = true;

  window.addEventListener('vite:preloadError', (event: Event) => {
    event.preventDefault();
    triggerSingleShotReloadIfAllowed();
  });
}
