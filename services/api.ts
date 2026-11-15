import { LinkResult, StatsData, ContributorsResponse, MyProfileResponse, RateLimitInfo, StoredLinkResponse, LeaderboardTimeframe } from '../types';
import { normalizeMetadata } from '../utils/helpers';
import { queryOptions } from '@tanstack/react-query';
import { getQueryClient } from '../lib/queryClient';
import {
  appendContributorIdentity,
  getContributorIdentity,
  getContributorHeaders,
  getContributorPayload,
  rememberContributorProfile,
} from '../utils/contributorIdentity';

const BASE_URL =
  process.env.NEXT_PUBLIC_TELECHECK_API_URL?.replace(/\/$/, '') ||
  'https://telecheck.vercel.app';

const ASYNC_JOB_INITIAL_POLL_MS = 500;
const ASYNC_JOB_MAX_POLL_MS = 1500;
const ASYNC_JOB_POLL_BACKOFF_MS = 250;
const ASYNC_JOB_MAX_POLL_FAILURES = 5;
const ASYNC_JOB_TIMEOUT_MS = 10 * 60 * 1000;

const isBrowser = typeof window !== 'undefined';

// ── Query cache (TanStack Query) ──
export type CacheScope = 'links' | 'contributors' | 'profile' | 'stats' | 'tags';

export type SavedLinksParams = {
  limit: number;
  offset: number;
  platform: string;
  search: string;
  user: string;
  sortBy: 'checked_at' | 'id' | 'created_at';
  sortOrder: 'asc' | 'desc';
};

export const queryKeys = {
  stats: () => ['stats', '24h'] as const,
  linksStats: () => ['links', 'stats'] as const,
  savedLinks: (params: SavedLinksParams) => ['links', 'list', params] as const,
  tags: () => ['tags'] as const,
  contributors: (limit: number, offset: number, timeframe: string) =>
    ['contributors', limit, offset, timeframe] as const,
  profile: (firebaseUid?: string | null) =>
    firebaseUid
      ? (['profile', 'firebase', firebaseUid] as const)
      : (['profile', 'device', getContributorIdentity().deviceId] as const),
};

/** Mark cached data stale without refetching active queries. The next read refetches. */
export function markStale(...scopes: CacheScope[]) {
  const queryClient = getQueryClient();
  for (const scope of scopes) {
    void queryClient.invalidateQueries({ queryKey: [scope], refetchType: 'none' });
  }
}

/** Mark cached data stale and refetch any query that is currently on screen. */
export function refreshData(...scopes: CacheScope[]) {
  const queryClient = getQueryClient();
  return Promise.all(scopes.map(scope => queryClient.invalidateQueries({ queryKey: [scope] })));
}

/** After a successful link check, cached lists and counters are out of date. */
function afterLinksChecked() {
  markStale('contributors', 'profile', 'links');
  void refreshData('stats');
}
// ── Rate Limit Tracking ──
let _lastRateLimitInfo: RateLimitInfo | null = null;

function extractRateLimitInfo(response: Response): RateLimitInfo | null {
  const limit = response.headers.get('X-RateLimit-Limit');
  const remaining = response.headers.get('X-RateLimit-Remaining');
  const reset = response.headers.get('X-RateLimit-Reset');
  if (limit && remaining && reset) {
    const info: RateLimitInfo = {
      limit: parseInt(limit, 10),
      remaining: parseInt(remaining, 10),
      reset: parseInt(reset, 10),
    };
    _lastRateLimitInfo = info;
    return info;
  }
  return null;
}

export function getLastRateLimitInfo(): RateLimitInfo | null {
  return _lastRateLimitInfo;
}

// --------------------------------------------
// STATS
// --------------------------------------------
export const statsQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.stats(),
    queryFn: async (): Promise<StatsData> => {
      const response = await fetch(`${BASE_URL}/stats?period=24h`);
      if (!response.ok) throw new Error(`Failed to fetch stats (HTTP ${response.status})`);
      return response.json();
    },
  });
// --------------------------------------------
// SINGLE LINK CHECK
// --------------------------------------------
export const checkSingleLink = async (link: string, authToken?: string | null): Promise<LinkResult> => {
  try {
    const cleanLink = link.trim();
    const params = appendContributorIdentity(
      new URLSearchParams({ link: cleanLink })
    );

    const response = await fetch(
      `${BASE_URL}/?${params.toString()}`,
      { headers: getContributorHeaders(undefined, authToken) }
    );

    extractRateLimitInfo(response);

    if (response.status === 429) {
      const data = await response.json();
      return {
        link: cleanLink,
        status: 'unknown',
        reason: data.error || 'Rate limited. Please wait.',
      };
    }

    if (!response.ok) {
      if (response.status === 403) {
        const errData = await response.json().catch(() => ({}));
        if (errData.banned || errData.status === 'suspended') {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('telecheck:banned', { detail: errData }));
          }
          return {
            link: cleanLink,
            status: 'invalid',
            reason: errData.error || 'Account suspended',
          };
        }
      }
      throw new Error('Failed to check link');
    }

    const data = await response.json();
    afterLinksChecked();

    return {
      link: cleanLink,
      status: data.status?.toLowerCase() || 'unknown',
      reason: data.reason || data.message || undefined,
      cached: data.cached === true,
      details: normalizeMetadata(data.metadata)
    };
  } catch (error) {
    return {
      link,
      status: 'unknown',
      reason: error instanceof Error ? error.message : 'Network error'
    };
  }
};

// --------------------------------------------
// ASYNC JOB POLLING (for QStash background processing)
// --------------------------------------------
export type JobStatus = {
  id: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  total_links: number;
  processed_links: number;
  valid_count: number;
  invalid_count: number;
  unknown_count: number;
  results: any[];
  error?: string;
};

export const pollJobStatus = async (
  jobId: string,
  authToken?: string | null
): Promise<JobStatus | null> => {
  try {
    const response = await fetch(`${BASE_URL}/jobs/${jobId}`, {
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
    });
    if (!response.ok) {
      if ([401, 403, 404].includes(response.status)) {
        const data = await response.json().catch(() => null);
        throw new Error(
          `Job polling failed (HTTP ${response.status}): ${data?.error || 'Unable to retrieve this job.'}`
        );
      }
      return null;
    }
    return await response.json();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Job polling failed')) {
      throw error;
    }
    return null;
  }
};

// --------------------------------------------
// BULK LINK CHECK (with async QStash support)
// --------------------------------------------
export const checkBulkLinks = async (
  links: string[],
  options?: {
    onAsyncJob?: (jobId: string) => void;
    onJobStatus?: (status: JobStatus['status'], job: JobStatus) => void;
    onProgress?: (processed: number, total: number) => void;
    onStreamResults?: (results: LinkResult[]) => void;
    forceAsync?: boolean;
    authToken?: string | null;
  }
): Promise<LinkResult[]> => {
  try {
    const cleanLinks = links.map(l => l.trim()).filter(Boolean);
    if (!cleanLinks.length) return [];

    const asyncParam = (options?.forceAsync || cleanLinks.length > 25) ? '?async=true' : '';

    const response = await fetch(`${BASE_URL}/${asyncParam}`, {
      method: 'POST',
      headers: getContributorHeaders('application/json', options?.authToken),
      body: JSON.stringify({
        links: cleanLinks,
        ...getContributorPayload(),
      })
    });

    extractRateLimitInfo(response);

    if (response.status === 429) {
      const data = await response.json();
      return cleanLinks.map(l => ({
        link: l,
        status: 'unknown',
        reason: data.error || 'Rate limited. Please wait.',
      }));
    }

    if (response.status !== 200 && response.status !== 202) {
      const data = await response.json().catch(() => null);
      if (response.status === 403 && (data?.banned || data?.status === 'suspended')) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('telecheck:banned', { detail: data }));
        }
      }
      if (response.status === 401) {
        throw new Error(data?.error || 'Please sign in before validating links.');
      }
      throw new Error(data?.error || `Failed to validate links (HTTP ${response.status})`);
    }

    const data = await response.json();

    // ── Async Job Flow (Checks for jobId instead of strict 202 status) ──
    if (data.jobId) {
      options?.onAsyncJob?.(data.jobId);

      const results: LinkResult[] = [];
      let lastProcessed = 0;
      let pollDelay = ASYNC_JOB_INITIAL_POLL_MS;
      let failedPolls = 0;
      const pollingDeadline = Date.now() + ASYNC_JOB_TIMEOUT_MS;

      while (true) {
        if (Date.now() >= pollingDeadline) {
          throw new Error('This job took too long to finish. Please try again.');
        }

        await new Promise(r => setTimeout(r, pollDelay));
        const job = await pollJobStatus(data.jobId, options?.authToken);
        if (!job) {
          failedPolls += 1;
          if (failedPolls >= ASYNC_JOB_MAX_POLL_FAILURES) {
            throw new Error('Unable to retrieve job status. Please try again.');
          }
          pollDelay = Math.min(pollDelay + ASYNC_JOB_POLL_BACKOFF_MS, ASYNC_JOB_MAX_POLL_MS);
          continue;
        }

        failedPolls = 0;

        options?.onJobStatus?.(job.status, job);
        options?.onProgress?.(job.processed_links, job.total_links);

        if (job.results && job.results.length > lastProcessed) {
          const newResults: LinkResult[] = [];
          for (const r of job.results.slice(lastProcessed)) {
            const meta = r.metadata || {};
            newResults.push({
              link: r.url || r.link || 'Unknown',
              status: r.status?.toLowerCase() || 'unknown',
              cached: r.cached === true,
              details: normalizeMetadata(meta)
            });
          }
          results.push(...newResults);
          options?.onStreamResults?.(newResults);
          lastProcessed = job.results.length;
          pollDelay = ASYNC_JOB_INITIAL_POLL_MS;
        } else {
          pollDelay = Math.min(pollDelay + ASYNC_JOB_POLL_BACKOFF_MS, ASYNC_JOB_MAX_POLL_MS);
        }

        if (job.status === 'completed' || job.status === 'failed') {
          break;
        }
      }

      afterLinksChecked();
      return results;
    }

    // ── Synchronous Flow ──
    afterLinksChecked();

    let apiResults: any[] = [];

    if (data.jobId) {
      // This is handled above, but just in case
      apiResults = [];
    } else if (data.groups) {
      apiResults = [
        ...(data.groups.valid || []),
        ...(data.groups.invalid || []),
        ...(data.groups.unknown || [])
      ];
    } else if (data.valid || data.invalid || data.unknown) {
      // Handle alternative grouping format
      apiResults = [
        ...(Array.isArray(data.valid) ? data.valid : []),
        ...(Array.isArray(data.invalid) ? data.invalid : []),
        ...(Array.isArray(data.unknown) ? data.unknown : [])
      ];
    } else if (Array.isArray(data)) {
      apiResults = data;
    } else if (data.data && Array.isArray(data.data)) {
      apiResults = data.data;
    } else if (Array.isArray(data.results)) {
      apiResults = data.results;
    } else if (data.error) {
      console.warn('API returned error with 200 status:', data.error);
      return cleanLinks.map(l => ({
        link: l,
        status: 'unknown',
        reason: typeof data.error === 'string' ? data.error : 'API Error'
      }));
    } else {
      console.warn('Unexpected API response:', data);
      const preview = JSON.stringify(data).substring(0, 40);
      return cleanLinks.map(l => ({
        link: l,
        status: 'unknown',
        reason: `Invalid API response: ${preview}...`
      }));
    }

    return apiResults.map(r => {
      const meta = r.metadata || {};
      return {
        link: r.link || r.url || 'Unknown Link',
        status: r.status?.toLowerCase() || 'unknown',
        reason: r.reason || r.message || undefined,
        cached: r.cached === true,
        details: normalizeMetadata(meta)
      };
    });
  } catch (error) {
    console.error('Bulk check error:', error);
    return links.map(l => ({
      link: l,
      status: 'unknown',
      reason: error instanceof Error ? error.message : 'Network or API Error'
    }));
  }
};

// --------------------------------------------
// VALIDATE SAVED LINKS (re-check + delete expired from DB)
// --------------------------------------------
export const validateSavedLinks = async ({
  platform,
  limit = '100',
  offset = 0,
  authToken
}: {
  platform?: string;
  limit?: string;
  offset?: number;
  authToken?: string | null;
} = {}): Promise<{
  processed: number;
  kept: number;
  deleted: number;
  skipped?: number;
  details?: Array<{ url: string; action: string; status: string }>;
}> => {
  try {
    const params = new URLSearchParams({
      limit: limit,
      offset: String(offset)
    });

    if (platform) params.set('platform', platform);
    appendContributorIdentity(params);

    const response = await fetch(`${BASE_URL}/links/validate?${params.toString()}`, {
      method: 'POST',
      headers: getContributorHeaders(undefined, authToken)
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => null);
      throw new Error(errData?.error || `Failed to validate links (HTTP ${response.status})`);
    }

    // After mutation, clear the links cache so we don't serve stale invalid links
    markStale('links', 'contributors', 'profile', 'stats');

    return await response.json();
  } catch (error) {
    console.error('Validate links error:', error);
    throw error;
  }
};

// --------------------------------------------
// SAVED LINKS (with search)
// --------------------------------------------
export const linksStatsQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.linksStats(),
    queryFn: async (): Promise<{ total: number; telegram: number; mega: number }> => {
      const response = await fetch(`${BASE_URL}/links/stats`);
      if (!response.ok) throw new Error(`Failed to fetch link stats (HTTP ${response.status})`);
      return response.json();
    },
  });

export function normalizeSavedLinksParams(input: Partial<SavedLinksParams> = {}): SavedLinksParams {
  return {
    limit: input.limit ?? 50,
    offset: input.offset ?? 0,
    platform: input.platform && input.platform !== 'all' ? input.platform : 'all',
    search: input.search ?? '',
    user: input.user ?? '',
    sortBy: input.sortBy ?? 'checked_at',
    sortOrder: input.sortOrder ?? 'desc',
  };
}

const requestSavedLinks = async (
  params: SavedLinksParams,
  signal?: AbortSignal
): Promise<StoredLinkResponse> => {
  const query = new URLSearchParams({
    limit: String(params.limit),
    offset: String(params.offset),
  });
  if (params.platform !== 'all') query.set('platform', params.platform);
  if (params.search) query.set('search', params.search);
  if (params.user) query.set('username', params.user);
  query.set('sort_by', params.sortBy);
  query.set('order', params.sortOrder);

  const response = await fetch(`${BASE_URL}/links?${query.toString()}`, {
    signal,
    headers: getContributorHeaders(),
  });
  if (!response.ok) throw new Error(`Failed to fetch saved links (HTTP ${response.status})`);

  const data = await response.json();
  return { ...data, links: Array.isArray(data.links) ? data.links : [] };
};

export const savedLinksQueryOptions = (input?: Partial<SavedLinksParams>) => {
  const params = normalizeSavedLinksParams(input);
  return queryOptions({
    queryKey: queryKeys.savedLinks(params),
    queryFn: ({ signal }) => requestSavedLinks(params, signal),
  });
};

/** Imperative read through the shared query cache. Failures return an empty page and are not cached. */
export const fetchSavedLinks = async (
  input?: Partial<SavedLinksParams>
): Promise<StoredLinkResponse> => {
  const options = savedLinksQueryOptions(input);
  try {
    return await getQueryClient().fetchQuery(options);
  } catch (error) {
    console.error('Error fetching saved links:', error);
    const params = normalizeSavedLinksParams(input);
    return { total: 0, limit: params.limit, offset: params.offset, links: [] };
  }
};

// --------------------------------------------
// CONTRIBUTORS
// --------------------------------------------
export const fetchContributors = async ({
  limit = 20,
  offset = 0,
  timeframe = 'all'
}: {
  limit?: number;
  offset?: number;
  timeframe?: LeaderboardTimeframe;
} = {}): Promise<ContributorsResponse> => {
  try {
    return await getQueryClient().fetchQuery({
      queryKey: queryKeys.contributors(limit, offset, timeframe),
      queryFn: async (): Promise<ContributorsResponse> => {
        const params = new URLSearchParams({
          limit: String(limit),
          offset: String(offset),
          timeframe: String(timeframe)
        });
        const response = await fetch(`${BASE_URL}/contributors?${params.toString()}`);
        if (!response.ok) throw new Error('Failed to fetch contributors');
        return response.json();
      },
    });
  } catch (error) {
    console.error('Error fetching contributors:', error);
    return { total: 0, limit, offset, timeframe, contributors: [] };
  }
};

// --------------------------------------------
// MY PROFILE
// --------------------------------------------
const EMPTY_PROFILE: MyProfileResponse = { username: null, links_added: 0, rank: null };

// Guest and banned responses must not be served from cache: the next call refetches.
const uncacheableProfiles = new WeakSet<object>();
const uncacheable = (profile: MyProfileResponse) => {
  uncacheableProfiles.add(profile);
  return profile;
};

const requestMyProfile = async ({
  authToken,
  firebaseUid,
}: {
  authToken?: string | null;
  firebaseUid?: string | null;
}): Promise<MyProfileResponse> => {
  const profileParams = appendContributorIdentity(new URLSearchParams());
  const response = await fetch(`${BASE_URL}/contributors/me?${profileParams.toString()}`, {
    headers: getContributorHeaders(undefined, authToken)
  });

  if (response.status === 403) {
    const errData = await response.json().catch(() => ({}));
    if (errData.banned || errData.status === 'suspended') {
      const bannedProfile: MyProfileResponse = {
        username: null,
        links_added: 0,
        rank: null,
        is_banned: true,
        banned: true,
        status: 'suspended',
        contact: errData.contact || '@saahiyo',
      };
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('telecheck:banned', { detail: bannedProfile }));
      }
      return uncacheable(bannedProfile);
    }
  }

  if (response.status === 401 || response.status === 404) {
    // Normal guest/anonymous state when not signed in or no profile created yet
    return uncacheable({ ...EMPTY_PROFILE });
  }

  if (!response.ok) throw new Error('Failed to fetch my profile');

  const profile = await response.json() as MyProfileResponse;
  if (profile.is_banned || profile.banned || profile.status === 'suspended') {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('telecheck:banned', { detail: profile }));
    }
  }

  // Browser storage represents only the pre-login, device-based identity.
  // Never let it overwrite the profile selected by a verified Firebase UID.
  return firebaseUid ? profile : rememberContributorProfile(profile);
};

export const fetchMyProfile = async ({
  authToken,
  firebaseUid,
}: {
  authToken?: string | null;
  firebaseUid?: string | null;
} = {}): Promise<MyProfileResponse> => {
  const queryClient = getQueryClient();
  const queryKey = queryKeys.profile(firebaseUid);
  try {
    const profile = await queryClient.fetchQuery({
      queryKey,
      queryFn: () => requestMyProfile({ authToken, firebaseUid }),
    });
    if (uncacheableProfiles.has(profile)) {
      void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
    }
    return profile;
  } catch (error) {
    console.error('Error fetching my profile:', error);
    return { ...EMPTY_PROFILE };
  }
};

// --------------------------------------------
// TAGS
// --------------------------------------------
export const tagsQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.tags(),
    queryFn: async (): Promise<string[]> => {
      const response = await fetch(`${BASE_URL}/tags`);
      if (!response.ok) throw new Error('Failed to fetch tags');
      const data = await response.json();
      return data.tags || [];
    },
  });

export const updateLinkTags = async (url: string, tags: string[], authToken?: string | null): Promise<boolean> => {
  try {
    const response = await fetch(`${BASE_URL}/links/tags`, {
      method: 'POST',
      headers: getContributorHeaders('application/json', authToken),
      body: JSON.stringify({ url, tags })
    });

    if (!response.ok) throw new Error('Failed to update tags');

    markStale('links', 'tags');
    return true;
  } catch (error) {
    console.error('Error updating link tags:', error);
    return false;
  }
};

// --------------------------------------------
// CREATE TAG (admin / top-ranker only)
// --------------------------------------------
export const createTag = async (name: string, authToken?: string | null): Promise<boolean> => {
  try {
    const response = await fetch(`${BASE_URL}/tags`, {
      method: 'POST',
      headers: getContributorHeaders('application/json', authToken),
      body: JSON.stringify({ name: name.trim() }),
    });

    if (!response.ok) throw new Error('Failed to create tag');

    markStale('tags');
    return true;
  } catch (error) {
    console.error('Error creating tag:', error);
    return false;
  }
};

// --------------------------------------------
// DELETE TAG (admin / top-ranker only)
// --------------------------------------------
export const deleteTag = async (name: string, authToken?: string | null): Promise<boolean> => {
  try {
    const params = new URLSearchParams({ name: name.trim() });
    const response = await fetch(`${BASE_URL}/tags?${params.toString()}`, {
      method: 'DELETE',
      headers: getContributorHeaders(undefined, authToken),
    });

    if (!response.ok) throw new Error('Failed to delete tag');

    markStale('tags', 'links');
    return true;
  } catch (error) {
    console.error('Error deleting tag:', error);
    return false;
  }
};