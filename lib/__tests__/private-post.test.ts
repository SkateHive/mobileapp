import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivatePost, privateAncestor } from "../private-post";

test("a reply to an encrypted Snap inherits its cover before reaching the daily container", async () => {
  const snap = { author: "xvlad", permlink: "snap", json_metadata: '{"encrypted":true}',
    parent_author: "peak.snaps", parent_permlink: "snap-container-day" };
  const reply = { author: "reader", permlink: "reply", parent_author: snap.author, parent_permlink: snap.permlink };
  const calls: string[] = [];
  const root = await privateAncestor(reply.author, reply.permlink, async (_, link) => {
    calls.push(link);
    return link === "snap" ? snap : reply;
  });
  assert.deepEqual(calls, ["reply", "snap"]);
  assert.equal(root, snap);
  assert.equal(isPrivatePost({ body: "skatehive:encrypted:v1:ciphertext", json_metadata: "{" }), true);
});

test("an unavailable or mismatched parent cannot expose a thread", async () => {
  await assert.rejects(privateAncestor("xvlad", "snap", async () => null));
  await assert.rejects(privateAncestor("xvlad", "snap", async () => ({author:"someone", permlink:"snap"})));
});

test("feed metadata keeps a post private even when the other metadata field is malformed", () => {
  assert.equal(isPrivatePost({ json_metadata: "{", post_json_metadata: { encrypted: { v: 1 } } }), true);
  assert.equal(isPrivatePost({ post_json_metadata: '{"tags":["skate"]}' }), false);
});
