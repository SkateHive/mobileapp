import { test } from "node:test";
import assert from "node:assert/strict";
import {
  apiSnapToPost,
  firstProfilePage,
  loadProfilePage,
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
