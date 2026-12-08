export type ChainPost = {author: string; permlink: string; parent_author?: string; parent_permlink?: string;
  body?: string; json_metadata?: unknown; post_json_metadata?: unknown; root_author?: string; root_permlink?: string};

export function isPrivatePost(post: Pick<ChainPost, "body" | "json_metadata" | "post_json_metadata">) {
  if (post.body?.startsWith("skatehive:encrypted:v1:")) return true;
  return [post.json_metadata, post.post_json_metadata].some(value => {
    try {
      const meta = typeof value === "string" ? JSON.parse(value) : value;
      return !!(meta && typeof meta === "object" && "encrypted" in meta && meta.encrypted);
    } catch { return false; }
  });
}

// Follow the parent chain so a link to a plaintext reply under a locked Snap
// cannot open its conversation through the public daily container.
export async function privateAncestor(author: string, permlink: string, load: (a: string, p: string) => Promise<ChainPost | null>) {
  const seen = new Set<string>();
  for (;;) {
    const id = author + "/" + permlink;
    if (seen.has(id)) throw new Error("Invalid thread");
    seen.add(id);
    const post = await load(author, permlink);
    if (!post || post.author !== author || post.permlink !== permlink) throw new Error("Unknown post");
    if (isPrivatePost(post)) return post;
    if (!post.parent_author || (post.parent_author === "peak.snaps" && post.parent_permlink?.startsWith("snap-container-"))) return null;
    author = post.parent_author;
    permlink = post.parent_permlink || "";
  }
}
