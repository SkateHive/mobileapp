import { isPrivatePost } from "~/lib/private-post";
import { useEffect, useMemo } from 'react';
import { useQuery, useInfiniteQuery, infiniteQueryOptions, QueryClient } from '@tanstack/react-query';
import {
  getFeed,
  getBalance,
  getRewards,
  getVideoFeed,
  fetchFeedPage,
  FEED_TIMEOUT_MS } from '../api';
import { API_BASE_URL, LEADERBOARD_API_URL, HIVE_AVATAR_URL } from '../constants';
import { extractMediaFromBody, filterDeletedPosts, metadataImageUrl } from '../utils';
import { filterModeratedPosts } from '../moderation';
import type { Post } from '../types';

// ============================================================================
// VIDEO FEED — shared query for prefetch on login + use on videos tab
// ============================================================================

export interface VideoPost {
  videoUrl: string;
  username: string;
  permlink: string;
  author: string;
  title: string;
  created: string;
  votes: number;
  payout: string;
  replies: number;
  thumbnailUrl?: string;
  tags: string[];
  active_votes: { voter: string; weight: number }[];
}

// Paged since the tab would otherwise stop after the first 30 clips.
const VIDEO_FEED_QUERY_KEY = ['videoFeed', 'pages'] as const;
const VIDEO_PAGE_SIZE = 30;
const VIDEO_FEED_STALE_TIME = 1000 * 60 * 1; // 1 minute (API caches for 60s)

/**
 * Fallback: extract videos client-side from the general feed endpoint.
 * Used when /api/v2/videos is not deployed yet.
 */
function extractVideosFromFeed(posts: Post[]): VideoPost[] {
  const videoList: VideoPost[] = [];
  posts.forEach((post: Post) => {
    if (isPrivatePost(post)) return;
    const media = extractMediaFromBody(post.body);
    const videoMedia = media.filter((m) => m.type === 'video');
    const rawPost = post as any;

    if (videoMedia.length > 0) {
      // The feed API sends the metadata as `post_json_metadata` (an object).
      const rawMetadata = rawPost.json_metadata ?? rawPost.post_json_metadata;
      let metadata: any = {};
      try {
        metadata = typeof rawMetadata === 'string' ? JSON.parse(rawMetadata) : rawMetadata;
      } catch { metadata = {}; }

      const imageMedia = media.filter((m) => m.type === 'image');
      videoMedia.forEach((video) => {
        const thumbnail = metadataImageUrl(metadata) || imageMedia[0]?.url;
        videoList.push({
          videoUrl: video.url,
          username: post.author,
          permlink: post.permlink,
          author: post.author,
          title: post.title || '',
          created: post.created || '',
          votes: rawPost.net_votes || 0,
          payout: rawPost.pending_payout_value || rawPost.total_payout_value || '0',
          replies: rawPost.children || 0,
          thumbnailUrl: thumbnail,
          tags: metadata?.tags || [],
          // The feed API names the vote list `votes`, not `active_votes`.
          active_votes: rawPost.active_votes || rawPost.votes || [],
        });
      });
    }
  });
  return videoList;
}

interface VideoFeedPage {
  videos: VideoPost[];
  nextPage?: number;
}

// /videos goes cold every few minutes and then answers in 10-20 s (warm: under
// 0.1 s), while the general feed answers cold in ~5 s. When /videos hasn't
// answered by this point, the first page also asks the general feed and shows
// whichever arrives first.
export const VIDEO_RACE_MS = 4_000;
// The longest the first page can take: /videos gives up at FEED_TIMEOUT_MS and
// the fallback, started at VIDEO_RACE_MS at the latest, too. The query adds no
// retries of its own (retry: 0): before, React Query's default 2 retries
// multiplied 20 s + 20 s into ~2 min before the error showed. The user retries
// with the Try Again buttons.
export const VIDEO_PAGE_DEADLINE_MS = VIDEO_RACE_MS + FEED_TIMEOUT_MS;

export interface VideoFeedDeps {
  getVideoFeed: typeof getVideoFeed;
  fetchFeedPage: typeof fetchFeedPage;
  /** Runs fn after ms; returns a cancel function. */
  after: (ms: number, fn: () => void) => () => void;
}
const realDeps: VideoFeedDeps = {
  getVideoFeed,
  fetchFeedPage,
  after: (ms, fn) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
};

async function fetchVideosEndpointPage(page: number, deps: VideoFeedDeps): Promise<VideoFeedPage | null> {
  const result = await deps.getVideoFeed(page, VIDEO_PAGE_SIZE);
  if (!result) return null;
  const mapped = result.data.filter((entry: Post) => !isPrivatePost(entry)).map((entry: any) => ({
    ...entry,
    username: entry.author,
  }));
  const pagination = result.pagination;
  return {
    videos: filterModeratedPosts(filterDeletedPosts(mapped)),
    nextPage: pagination?.hasNextPage ? pagination.nextPage ?? page + 1 : undefined,
  };
}

// Page param 0 is the first page: /videos page 1, or the general feed when
// /videos is slow or fails. Params 1, 2, ... are /videos pages only.
const FIRST_PAGE = 0;

export async function fetchVideoFeedPage(page: number, deps: VideoFeedDeps = realDeps): Promise<VideoFeedPage> {
  if (page !== FIRST_PAGE) {
    // A later page failing (getVideoFeed gives up with null) must not look like
    // the end of the feed: throw, so the list shows a retry for the next page.
    const result = await fetchVideosEndpointPage(page, deps);
    if (!result) throw new Error(`Video feed page ${page} failed to load`);
    return result;
  }

  return new Promise((resolve, reject) => {
    let failures = 0;
    const fail = () => {
      // Both failed: an error with a retry, never an empty "no videos" feed.
      if (++failures === 2) reject(new Error("Video feed failed to load"));
    };
    let fallbackStarted = false;
    const startFallback = () => {
      if (fallbackStarted) return;
      fallbackStarted = true;
      deps.fetchFeedPage(1, 50, FEED_TIMEOUT_MS).then((posts) => {
        const videos = filterModeratedPosts(
          filterDeletedPosts(extractVideosFromFeed(filterDeletedPosts(posts)))
        );
        // The general feed has no video pages: the next page is /videos page
        // 1, whose clips already shown here are dropped by flattenVideoPages
        // (and when that leaves none, see lastPageAddedNothing).
        if (videos.length > 0) resolve({ videos, nextPage: 1 });
        else fail();
      }).catch(fail);
    };
    const cancelRace = deps.after(VIDEO_RACE_MS, startFallback);
    fetchVideosEndpointPage(1, deps).catch(() => null).then((result) => {
      cancelRace();
      if (result) return resolve(result);
      startFallback();
      fail();
    });
  });
}

export const videoFeedOptions = infiniteQueryOptions({
  queryKey: VIDEO_FEED_QUERY_KEY,
  queryFn: ({ pageParam }) => fetchVideoFeedPage(pageParam),
  initialPageParam: FIRST_PAGE,
  getNextPageParam: (last: VideoFeedPage) => last.nextPage,
  staleTime: VIDEO_FEED_STALE_TIME,
  // See VIDEO_PAGE_DEADLINE_MS: one bounded attempt per request. The login
  // prefetch uses these options too, and a prefetch that failed is not
  // silently retried when the tab mounts: the tab shows Try Again instead.
  retry: 0,
  retryOnMount: false,
});

// New posts arriving between two page loads shift the API's pages, so the
// same video can come back on the next page. Keep the first copy. A post can
// hold several clips (the general-feed fallback lists each), hence the URL.
export function videoKey(video: VideoPost): string {
  return `${video.author}-${video.permlink}-${video.videoUrl}`;
}

function flattenVideoPages(pages: VideoFeedPage[] | undefined): VideoPost[] {
  if (!pages) return [];
  const seen = new Set<string>();
  const out: VideoPost[] = [];
  for (const page of pages) {
    for (const video of page.videos) {
      const key = videoKey(video);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(video);
    }
  }
  return out;
}

/**
 * True when the newest page only repeated clips already listed: /videos page 1
 * after a general-feed first page, which measured 34 clips covering all 30 of
 * it. The list doesn't grow, so FlatList never calls onEndReached again.
 */
export function lastPageAddedNothing(pages: VideoFeedPage[] | undefined): boolean {
  if (!pages || pages.length < 2) return false;
  return flattenVideoPages(pages).length === flattenVideoPages(pages.slice(0, -1)).length;
}

/**
 * The Videos tab feed. `data` is the flat list of every page loaded so far;
 * call `fetchNextPage` near the end of the list to keep going.
 */
export function useVideoFeed() {
  const query = useInfiniteQuery(videoFeedOptions);
  const videos = useMemo(() => flattenVideoPages(query.data?.pages), [query.data]);
  const stalled = useMemo(() => lastPageAddedNothing(query.data?.pages), [query.data]);
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    // Not after a failure: the list shows its own retry for that.
    if (stalled && hasNextPage && !isFetching && !isFetchNextPageError) fetchNextPage();
  }, [stalled, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  return { ...query, data: videos };
}

export function prefetchVideoFeed(queryClient: QueryClient) {
  queryClient.prefetchInfiniteQuery(videoFeedOptions);
}

/**
 * Prefetch thumbnails and avatars while user is on login screen.
 * Warms image cache so the videos tab renders instantly.
 */
export async function warmUpVideoAssets(queryClient: QueryClient) {
  const { Image } = require('react-native');

  let data: VideoPost[] | undefined;
  try {
    const feed = await queryClient.ensureInfiniteQueryData(videoFeedOptions);
    data = feed?.pages[0]?.videos;
  } catch {
    // The feed didn't load: the Videos tab shows the error and a retry.
    return;
  }

  if (!data || data.length === 0) return;

  const thumbnailUrls = data
    .slice(0, 2)
    .map((v: VideoPost) => v.thumbnailUrl)
    .filter(Boolean) as string[];

  const avatarUrls = [...new Set(data.slice(0, 2).map((v: VideoPost) => `${HIVE_AVATAR_URL}/${v.username}/avatar`))];

  const allUrls = [...thumbnailUrls, ...avatarUrls];
  for (let i = 0; i < allUrls.length; i += 3) {
    const batch = allUrls.slice(i, i + 3);
    await Promise.allSettled(batch.map(url => Image.prefetch(url)));
  }
}

interface ProfileData {
  name: string;
  reputation: string;
  followers: string;
  followings: string;
  community_followers: string;
  community_followings: string;
  community_totalposts: string;
  vp_percent: string;
  rc_percent: string;
  hp_equivalent: string;
  total_posts: string;
  posting_metadata?: {
    profile: {
      name: string;
      about: string;
      profile_image?: string;
      cover_image?: string;
      location?: string;
    }
  }
}

const SPECTATOR_PROFILE: ProfileData = {
  name: 'SPECTATOR',
  reputation: '0',
  followers: '0',
  followings: '0',
  community_followers: '0',
  community_followings: '0',
  vp_percent: '0',
  rc_percent: '0',
  hp_equivalent: '0',
  total_posts: '0',
  community_totalposts: '0',
  posting_metadata: {
    profile: {
      name: 'Spectator',
      about: '',
      profile_image: '',
      cover_image: '',
      location: '',
    }
  }
};

export function useBalance(username: string | null) {
  return useQuery({
    queryKey: ['balance', username],
    queryFn: () => username ? getBalance(username) : null,
    enabled: !!username && username !== 'SPECTATOR',
  });
}

export function useRewards(username: string | null) {
  return useQuery({
    queryKey: ['rewards', username],
    queryFn: () => username ? getRewards(username) : null,
    enabled: !!username && username !== 'SPECTATOR',
  });
}

export function useProfile(username: string | null) {
  return useQuery<ProfileData, Error>({
    queryKey: ['profile', username],
    queryFn: async (): Promise<ProfileData> => {
      if (!username || username === 'SPECTATOR') {
        return SPECTATOR_PROFILE;
      }
      const profileResponse = await fetch(`${API_BASE_URL}/profile/${username}`);
      const profileJson = await profileResponse.json();
      if (profileJson.success) {
        return profileJson.data as ProfileData;
      }
      throw new Error('Failed to fetch profile data');
    },
    enabled: !!username,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });
}

interface LeaderboardData {
  id: number;
  hive_author: string;
  hive_balance: number;
  hp_balance: number;
  hbd_balance: number;
  hbd_savings_balance: number;
  has_voted_in_witness: boolean;
  eth_address: string;
  gnars_balance: number;
  gnars_votes: number;
  skatehive_nft_balance: number;
  max_voting_power_usd: number;
  last_updated: string;
  last_post: string;
  post_count: number;
  points: number;
  giveth_donations_usd: number;
  giveth_donations_amount: number;
}

export function useLeaderboard() {
  return useQuery({
    queryKey: ['leaderboard'],
    queryFn: async () => {
      const response = await fetch(LEADERBOARD_API_URL);
      if (!response.ok) {
        throw new Error('Failed to fetch leaderboard data');
      }
      const data: LeaderboardData[] = await response.json();
      return data.sort((a, b) => b.points - a.points);
    },
    staleTime: 1000 * 60 * 5, // Cache for 5 minutes
  });
}

