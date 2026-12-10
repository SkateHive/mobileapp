import { test } from "node:test";
import assert from "node:assert/strict";
import {
  apiSnapToPost,
  firstProfilePage,
  loadProfilePage,
  mergeRecent,
  PROFILE_PAGE_SIZE,
  type ProfilePageDeps,
} from "../profile-posts";

// 45 snaps, newest first, in the feed API's shape.
const apiSnaps = Array.from({ length: 45 }, (_, i) => ({
  author: "knowhow92",
  permlink: `snap-${i}`,
  body: "kickflip",
  post_json_metadata: { tags: ["hive-173115"], image: [`https://img/${i}.jpg`] },
  votes: [{ voter: "xvlad", weight: 100, rshares: 5 }],
  children: i % 3,
}));

function deps(opts: { failPages?: number[] } = {}) {
  const calls = { api: [] as number[], hive: 0 };
  const d: ProfilePageDeps<any> = {
    fetchApiPage: async (page, limit) => {
      calls.api.push(page);
      if (opts.failPages?.includes(page)) throw new Error("API down");
      const posts = apiSnaps.slice((page - 1) * limit, page * limit);
      return { posts, hasNextPage: page * limit < apiSnaps.length };
    },
    fetchHivePage: async () => {
      calls.hive++;
      return calls.hive === 1 ? [{ permlink: "from-hive", json_metadata: "{}" }] : [];
    },
  };
  return { d, calls };
}

test("maps a feed item to the bridge shape the profile reads", () => {
  const post = apiSnapToPost(apiSnaps[0]);
  assert.deepEqual(post.json_metadata, apiSnaps[0].post_json_metadata);
  assert.deepEqual(post.active_votes, apiSnaps[0].votes);
  assert.equal(post.children, 0);
  // Fields already in bridge shape win.
  assert.equal(apiSnapToPost({ json_metadata: "{}", post_json_metadata: {} }).json_metadata, "{}");
  assert.deepEqual(apiSnapToPost({}).active_votes, []);
});

test("pages through the API until it has no next page", async () => {
  const { d, calls } = deps();
  let source = firstProfilePage();
  const all: any[] = [];
  for (let i = 0; i < 10; i++) {
    const page = await loadProfilePage(source, d);
    all.push(...page.posts);
    source = page.next;
    if (page.done) break;
  }
  assert.deepEqual(calls.api, [1, 2, 3]);
  assert.equal(calls.hive, 0);
  assert.equal(all.length, 45);
  assert.equal(PROFILE_PAGE_SIZE, 20);
  assert.deepEqual(all.map((p) => p.permlink), apiSnaps.map((p) => p.permlink));
});

test("falls back to the Hive scan when the first API page fails, and stays there", async () => {
  const { d, calls } = deps({ failPages: [1] });
  const first = await loadProfilePage(firstProfilePage(), d);
  assert.deepEqual(first.posts.map((p) => p.permlink), ["from-hive"]);
  assert.deepEqual(first.next, { kind: "hive" });
  assert.equal(first.done, false);

  const second = await loadProfilePage(first.next, d);
  assert.deepEqual(calls.api, [1]);
  assert.equal(second.done, true);
});

test("a later API page failing throws so the next scroll retries it", async () => {
  const { d, calls } = deps({ failPages: [2] });
  await assert.rejects(loadProfilePage({ kind: "api", page: 2 }, d));
  assert.equal(calls.hive, 0);
});

test("an empty first page is an empty profile, not a failure", async () => {
  const d: ProfilePageDeps<any> = {
    fetchApiPage: async () => ({ posts: [], hasNextPage: false }),
    fetchHivePage: async () => assert.fail("no Hive scan for an empty profile"),
  };
  const page = await loadProfilePage(firstProfilePage(), d);
  assert.deepEqual(page.posts, []);
  assert.equal(page.done, true);
});

// The API's page 1 is cached for minutes; the Hive batch has what was just posted.
const cached = [
  { permlink: "b", created: "2026-12-03T10:00:00.000Z" },
  { permlink: "a", created: "2026-12-02T10:00:00.000Z" },
];
const recentHive = [
  { permlink: "new", created: "2026-12-04T09:00:00" },
  { permlink: "b", created: "2026-12-03T10:00:00" },
];

test("merges the snaps Hive has and the cached API page lacks, newest first", () => {
  const merged = mergeRecent(cached, recentHive);
  assert.deepEqual(merged.map((p) => p.permlink), ["new", "b", "a"]);
  // The API copy of a post both have is the one kept.
  assert.equal(merged[1], cached[0]);
  assert.equal(mergeRecent(cached, []), cached);
  assert.deepEqual(mergeRecent([], recentHive).map((p) => p.permlink), ["new", "b"]);
});

test("own profile: page 1 merges the recent Hive batch, later pages do not ask for it", async () => {
  let recentCalls = 0;
  const d: ProfilePageDeps<any> = {
    fetchApiPage: async (page) => ({ posts: page === 1 ? cached : [], hasNextPage: page === 1 }),
    fetchHivePage: async () => assert.fail("no Hive scan when the API answers"),
    fetchRecentHive: async () => (recentCalls++, recentHive),
  };
  const first = await loadProfilePage(firstProfilePage(), d);
  assert.deepEqual(first.posts.map((p) => p.permlink), ["new", "b", "a"]);
  await loadProfilePage(first.next, d);
  assert.equal(recentCalls, 1);
});

test("own profile: an empty cached page 1 still shows the snap just posted", async () => {
  const d: ProfilePageDeps<any> = {
    fetchApiPage: async () => ({ posts: [], hasNextPage: false }),
    fetchHivePage: async () => assert.fail("no Hive scan when the API answers"),
    fetchRecentHive: async () => recentHive.slice(0, 1),
  };
  const page = await loadProfilePage(firstProfilePage(), d);
  assert.deepEqual(page.posts.map((p) => p.permlink), ["new"]);
});

test("own profile: the recent Hive batch failing leaves the API page as is", async () => {
  const d: ProfilePageDeps<any> = {
    fetchApiPage: async () => ({ posts: cached, hasNextPage: false }),
    fetchHivePage: async () => assert.fail("no Hive scan when the API answers"),
    fetchRecentHive: async () => { throw new Error("node down"); },
  };
  const page = await loadProfilePage(firstProfilePage(), d);
  assert.deepEqual(page.posts.map((p) => p.permlink), ["b", "a"]);
});
