import { QueryClient, isServer } from '@tanstack/react-query';

// Matches the TTL of the hand-written cache this replaced.
export const STALE_TIME_MS = 1000 * 60 * 2;

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_TIME_MS,
        gcTime: 1000 * 60 * 10,
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined;

/**
 * One shared client in the browser so plain modules (services/api.ts) and
 * React components read and write the same cache. On the server a fresh
 * client is created per call so data never leaks between requests.
 */
export function getQueryClient(): QueryClient {
  if (isServer) return makeQueryClient();
  if (!browserQueryClient) browserQueryClient = makeQueryClient();
  return browserQueryClient;
}
