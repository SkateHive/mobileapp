import { useState, useEffect, useRef, useCallback } from 'react';
import { getUserComments, isMissingAccountError, SNAPS_CONTAINER_AUTHOR, COMMUNITY_TAG } from '../hive-utils';
import { fetchAuthorFeedPage } from '../api';
import { loadProfilePage, firstProfilePage, type ProfileSource } from '../profile-posts';

// The author feed answers in under a second; past this, the Hive scan is faster.
const API_TIMEOUT_MS = 5_000;

interface LastPostInfo {
  author: string;
  permlink: string;
}

export function useUserComments(username: string | null, isOwnProfile = false) {
  const lastPostRef = useRef<LastPostInfo | null>(null);
  const sourceRef = useRef<ProfileSource>(firstProfilePage());
  const fetchedPermlinksRef = useRef<Set<string>>(new Set());
  const prevUsernameRef = useRef<string | null>(null);

  const [posts, setPosts] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  // fetchTrigger increments to force a new fetch (avoids the currentPage=1 stale problem)
  const [fetchTrigger, setFetchTrigger] = useState(0);

  // Filter comments by parent_author (peak.snaps)
  function filterByParentAuthor(posts: any[], targetAuthor: string): any[] {
    return posts.filter((post) => post.parent_author === targetAuthor);
  }

  // Filter comments by community tag
  function filterCommentsByTag(posts: any[], targetTag: string): any[] {
    return posts.filter((post) => {
      try {
        if (!post.json_metadata) return false;
        const metadata = typeof post.json_metadata === 'string'
          ? JSON.parse(post.json_metadata)
          : post.json_metadata;
        const tags = metadata.tags || [];
        return tags.includes(targetTag);
      } catch {
        return false;
      }
    });
  }

  // Fetch the next page: the SkateHive API, or the Hive history scan when it failed
  async function getMoreUserComments(): Promise<{ posts: any[]; done: boolean }> {
    if (!username || username === 'SPECTATOR') return { posts: [], done: true };
    const source = sourceRef.current;
    const page = await loadProfilePage(source, {
      fetchApiPage: (p, limit) => fetchAuthorFeedPage(username, p, limit, API_TIMEOUT_MS),
      fetchHivePage: getHiveComments,
      fetchRecentHive: isOwnProfile ? getRecentHiveSnaps : undefined,
    });
    // Unless a username change or refresh reset it meanwhile.
    if (sourceRef.current === source) sourceRef.current = page.next;
    return page;
  }

  // The snaps among the user's latest 20 Hive comments (own profile, page 1)
  async function getRecentHiveSnaps(): Promise<any[]> {
    if (!username) return [];
    const result = await getUserComments(username, 'comments', 20);
    return filterCommentsByTag(filterByParentAuthor(result, SNAPS_CONTAINER_AUTHOR), COMMUNITY_TAG);
  }

  // Fetch a batch of user posts from their Hive comment history
  async function getHiveComments(): Promise<any[]> {
    if (!username || username === 'SPECTATOR') return [];

    const pageSize = 10;
    const allFilteredPosts: any[] = [];
    let hasMoreData = true;
    let iterationCount = 0;
    const maxIterations = 10;
    const allPermlinks = new Set(fetchedPermlinksRef.current);

    while (allFilteredPosts.length < pageSize && hasMoreData && iterationCount < maxIterations) {
      iterationCount++;

      try {
        const result = await getUserComments(
          username,
          'comments',
          20,
          lastPostRef.current?.author,
          lastPostRef.current?.permlink
        );

        if (!result.length) {
          hasMoreData = false;
          break;
        }

        const parentFilteredPosts = filterByParentAuthor(result, SNAPS_CONTAINER_AUTHOR);
        const tagFilteredPosts = filterCommentsByTag(parentFilteredPosts, COMMUNITY_TAG);
        const uniquePosts = tagFilteredPosts.filter(post => !allPermlinks.has(post.permlink));

        uniquePosts.forEach(post => {
          allPermlinks.add(post.permlink);
          allFilteredPosts.push(post);
        });

        if (result.length > 0) {
          const lastItem = result[result.length - 1];
          lastPostRef.current = { author: lastItem.author, permlink: lastItem.permlink };
        }

        if (result.length < 20) hasMoreData = false;
      } catch (error) {
        // A handle with no Hive account behind it is an expected state, not a
        // failure: lite accounts post through @skatehive and are not on chain
        // until the crew sponsors them. The node answers "Account x does not
        // exist", or "invalid account name" for a handle Hive would never
        // accept. Either way there is nothing to fetch and nothing to report.
        if (!isMissingAccountError(error)) {
          console.error('Error fetching user posts:', error);
        }
        hasMoreData = false;
      }
    }

    // Cap permlinks Set to prevent unbounded memory growth
    if (allPermlinks.size > 500) {
      const arr = Array.from(allPermlinks);
      fetchedPermlinksRef.current = new Set(arr.slice(-500));
    } else {
      fetchedPermlinksRef.current = allPermlinks;
    }
    allFilteredPosts.sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime());
    return allFilteredPosts;
  }

  // Reset all state when username changes
  useEffect(() => {
    if (prevUsernameRef.current !== username) {
      prevUsernameRef.current = username;
      lastPostRef.current = null;
      sourceRef.current = firstProfilePage();
      fetchedPermlinksRef.current = new Set();
      setPosts([]);
      setHasMore(true);
      setFetchTrigger(0);
    }
  }, [username]);

  // Single effect that handles all fetching
  useEffect(() => {
    if (!username || username === 'SPECTATOR') {
      setPosts([]);
      setIsLoading(false);
      setHasMore(false);
      return;
    }

    let cancelled = false;

    const fetchPosts = async () => {
      setIsLoading(true);
      try {
        const { posts: newPosts, done } = await getMoreUserComments();
        if (cancelled) return;
        if (done) setHasMore(false);

        setPosts((prevPosts) => {
          const existingPermlinks = new Set(prevPosts.map((p) => p.permlink));
          const uniquePosts = newPosts.filter((p: any) => !existingPermlinks.has(p.permlink));

          if (uniquePosts.length === 0) {
            setHasMore(false);
          }

          const updated = [...prevPosts, ...uniquePosts];
          // Cap to 500 items to prevent unbounded memory growth
          return updated.length > 500 ? updated.slice(-500) : updated;
        });
      } catch (err) {
        // A later API page failed: keep hasMore so the next scroll retries it.
        console.warn('Error in fetchPosts:', err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    fetchPosts();

    return () => { cancelled = true; };
  }, [fetchTrigger, username]);

  // Load next page — just bump the trigger
  const loadNextPage = useCallback(() => {
    if (!isLoading && hasMore && username && username !== 'SPECTATOR') {
      setFetchTrigger((t) => t + 1);
    }
  }, [isLoading, hasMore, username]);

  // Refresh — reset everything and re-fetch
  const refresh = useCallback(() => {
    if (username && username !== 'SPECTATOR') {
      lastPostRef.current = null;
      sourceRef.current = firstProfilePage();
      fetchedPermlinksRef.current = new Set();
      setPosts([]);
      setHasMore(true);
      // Force a new fetch by bumping the trigger
      setFetchTrigger((t) => t + 1);
    }
  }, [username]);

  return {
    posts,
    isLoading,
    loadNextPage,
    hasMore,
    refresh
  };
}
