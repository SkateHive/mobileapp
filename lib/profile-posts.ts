/**
 * One page of a profile's snaps.
 *
 * The SkateHive API lists a user's snaps in one call (feed?author=..., under a
 * second). The Hive path scans the user's whole comment history 20 at a time
 * to find them, which took ~50 sequential calls and ~5 s to the first posts on
 * a busy profile. The API comes first; when its first page fails, the profile
 * switches to the Hive path until the next refresh.
 *
 * Kept free of React Native so it can be tested with fake fetchers.
 */

export const PROFILE_PAGE_SIZE = 20;

export type ProfileSource = { kind: "api"; page: number } | { kind: "hive" };

// A new object each time: the hook tells a reset apart by identity.
export const firstProfilePage = (): ProfileSource => ({ kind: "api", page: 1 });

export interface ProfilePageDeps<P> {
  fetchApiPage: (page: number, limit: number) => Promise<{ posts: any[]; hasNextPage: boolean }>;
  /** The next batch from the Hive history scan; empty when there is no more. */
  fetchHivePage: () => Promise<P[]>;
  /**
   * The user's own profile only: the snaps among their latest Hive comments.
   * The API's page 1 sits in a CDN cache for minutes, so a snap just posted
   * would be missing from it.
   */
  fetchRecentHive?: () => Promise<P[]>;
}

export interface ProfilePage<P> {
  posts: P[];
  next: ProfileSource;
  done: boolean;
}

/**
 * A feed API item in the shape bridge.get_account_posts returns, which the
 * profile grid and PostCard read: the API names the metadata
 * `post_json_metadata` and the vote list `votes`.
 */
export function apiSnapToPost(item: any): any {
  return {
    ...item,
    json_metadata: item.json_metadata ?? item.post_json_metadata ?? {},
    active_votes: item.active_votes ?? item.votes ?? [],
  };
}

// The API says "…Z", Hive leaves the zone off; both are UTC.
const time = (created: string) => new Date(created.endsWith("Z") ? created : created + "Z").getTime();

/** The API page plus the recent Hive snaps it lacks, newest first. */
export function mergeRecent(apiPosts: any[], recent: any[]): any[] {
  const known = new Set(apiPosts.map((p) => p.permlink));
  const missing = recent.filter((p) => !known.has(p.permlink));
  if (missing.length === 0) return apiPosts;
  return [...missing, ...apiPosts].sort((a, b) => time(b.created) - time(a.created));
}

export async function loadProfilePage<P>(
  source: ProfileSource,
  deps: ProfilePageDeps<P>
): Promise<ProfilePage<P>> {
  if (source.kind === "api") {
    // Started together with page 1; a failure only costs the freshness.
    const recent =
      source.page === 1 && deps.fetchRecentHive
        ? deps.fetchRecentHive().catch(() => [] as P[])
        : Promise.resolve([] as P[]);
    try {
      const { posts, hasNextPage } = await deps.fetchApiPage(source.page, PROFILE_PAGE_SIZE);
      return {
        posts: mergeRecent(posts.map(apiSnapToPost), await recent),
        next: { kind: "api", page: source.page + 1 },
        done: !hasNextPage,
      };
    } catch (error) {
      // A later page failing stays on the API so the next scroll retries it:
      // the Hive scan would start over from the newest post.
      if (source.page > 1) throw error;
      console.warn("Profile feed API failed, scanning Hive history instead:", error);
    }
  }
  const posts = await deps.fetchHivePage();
  return { posts, next: { kind: "hive" }, done: posts.length === 0 };
}
