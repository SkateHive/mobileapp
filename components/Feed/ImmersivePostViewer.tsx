import { isPrivatePost } from "~/lib/private-post";
import { PrivatePostCard } from "./PrivatePost";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  FlatList,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Share,
  useWindowDimensions,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from "react-native";
import { Image } from "expo-image";
import { SizedImage } from "~/components/ui/SizedImage";
import { useVideoPlayer, VideoView } from "expo-video";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as MediaLibrary from "expo-media-library";
import { File, Paths } from "expo-file-system";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Text } from "~/components/ui/text";
import { useAuth } from "~/lib/auth-provider";
import { castVote, canPost } from "~/lib/posting";
import { useToast } from "~/lib/toast-provider";
import { theme } from "~/lib/theme";
import { HIVE_AVATAR_URL } from "~/lib/constants";
import { extractMediaFromBody, formatPayout, metadataImageUrl } from "~/lib/utils";
import { DollarBurst, type DollarBurstHandle } from "~/components/ui/DollarBurst";
import { VideoActionRail } from "~/components/ui/VideoActionRail";
import { useVideoMuted } from "~/lib/video-mute";
import { t } from "~/lib/i18n";
import { recordVote, resolveVoteState, useVoteOverrides } from "~/lib/vote-store";
import { FullConversationDrawer } from "~/components/Feed/FullConversationDrawer";
import { setAndroidBuffer } from "~/lib/video-buffer";

const postKey = (p: any) => `${p.author}/${p.permlink}`;

/** Resolve the media to show: prefer a direct video, else the image set. */
function usePostMedia(post: any) {
  return useMemo(() => {
    const media = extractMediaFromBody(post?.body || "");
    const video = media.find((m) => m.type === "video");
    let metaImage: string | null = null;
    try {
      const meta =
        typeof post?.json_metadata === "string"
          ? JSON.parse(post.json_metadata)
          : post?.json_metadata || {};
      metaImage = metadataImageUrl(meta);
    } catch {}
    const bodyImages = media.filter((m) => m.type === "image").map((m) => m.url);
    const images = Array.from(
      new Set([...bodyImages, ...(metaImage ? [metaImage] : [])])
    );
    // A video snap has no markdown image, so its poster only ever comes from
    // json_metadata — the frame the transcoder extracted.
    const poster = video ? metaImage ?? bodyImages[0] : images[0];
    return { videoUrl: video?.url, images, poster };
  }, [post?.body, post?.json_metadata]);
}

/** Strip markdown media/markup for a short caption fallback. */
function captionFor(post: any): string {
  const title = String(post?.title || "").trim();
  // Snaps carry an auto-generated "RE: Snaps Container // <date>" title that's
  // noise — fall back to the body for those (and for titleless posts).
  const isAutoTitle = !title || /^RE:/i.test(title) || /snaps?\s*container/i.test(title);
  if (!isAutoTitle) return title;
  const body = String(post?.body || "")
    .replace(/!\[.*?\]\(.*?\)/g, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[#>*_`~]/g, "")
    .trim();
  return body.slice(0, 1500);
}

// ─── One full-screen post ─────────────────────────────────────────────────────
interface ItemProps {
  post: any;
  isActive: boolean;
  width: number;
  height: number;
  isLiked: boolean;
  voteCount: number;
  isVoting: boolean;
  canVote: boolean;
  isOwn: boolean;
  onVote: (post: any) => void;
  onComment: (post: any) => void;
  onShare: (post: any) => void;
  onClose: () => void;
  onOpenProfile: (author: string) => void;
  onToast: (msg: string, type?: "success" | "error") => void;
}

function ImmersivePostItem({
  post,
  isActive,
  width,
  height,
  isLiked,
  voteCount,
  isVoting,
  canVote,
  isOwn,
  onVote,
  onComment,
  onShare,
  onClose,
  onOpenProfile,
  onToast,
}: ItemProps) {
  const { videoUrl, images, poster } = usePostMedia(post);
  const [imageIndex, setImageIndex] = useState(0);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const lastTap = useRef(0);
  const burstRef = useRef<DollarBurstHandle>(null);
  const caption = captionFor(post);
  const payout = formatPayout(post);
  const avatarUrl = `${HIVE_AVATAR_URL}/${post.author}/avatar`;

  // Same deal as the Videos tab: a full-screen player starts with sound.
  const [isMuted, setMuted] = useVideoMuted(false);

  // expo-video player is created unconditionally (hooks rule); idle when no video.
  const player = useVideoPlayer(videoUrl ?? null, (p) => {
    p.loop = true;
    p.muted = isMuted;
    setAndroidBuffer(p, "idle"); // raised below for the post on screen
  });

  // Off-screen pages stay mounted; only the one in front downloads.
  useEffect(() => {
    setAndroidBuffer(player, isActive ? "active" : "idle");
  }, [isActive, player]);

  useEffect(() => {
    player.muted = isMuted;
  }, [isMuted, player]);

  // Hold to pause, release to resume — the one gesture left free. A single tap
  // can't do it: double-tap already votes, so a tap can only act after the
  // ~280ms that tells the two apart, and the pause lands visibly late.
  const [holding, setHolding] = useState(false);

  useEffect(() => {
    if (!videoUrl) return;
    if (isActive && !holding) player.play();
    else player.pause();
  }, [isActive, holding, videoUrl, player]);

  // The poster stays up until the surface actually renders a frame — the gateway
  // needs a second or two, and hiding it earlier just shows black. Playback state
  // isn't the same signal: the player reports playing before anything is drawn.
  const [hasFrames, setHasFrames] = useState(false);
  useEffect(() => {
    setHasFrames(false);
  }, [videoUrl]);

  // Collapse the caption when this post scrolls away, so it re-opens clean and
  // its expanded scroll-view never fights the vertical paging gesture.
  useEffect(() => {
    if (!isActive) setCaptionExpanded(false);
  }, [isActive]);

  const handleTap = useCallback(
    (e: GestureResponderEvent) => {
      const now = Date.now();
      const { locationX, locationY } = e.nativeEvent;
      if (now - lastTap.current < 280) {
        lastTap.current = 0;
        if (isOwn) return; // your own post — no self-vote on double-tap
        if (!canVote) {
          onVote(post); // surfaces the login prompt
          return;
        }
        // Same as the Videos tab: no celebration without a vote behind it.
        if (isLiked) return;
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        burstRef.current?.play(locationX, locationY);
        onVote(post);
      } else {
        lastTap.current = now;
      }
    },
    [canVote, isLiked, isOwn, onVote, post]
  );

  // Save the post's media (video or current image) to the camera roll.
  const handleDownload = useCallback(async () => {
    if (downloading) return;
    // Alert, not the toast: toasts render in the root tree, which is BEHIND
    // this full-screen Modal. Every outcome here was invisible, so a failing
    // download and a working one looked exactly the same — like a dead button.
    const say = (msg: string) => Alert.alert(t("feed.viewer.save_title"), msg);
    const url = videoUrl || images[imageIndex] || images[0];
    if (!url) {
      say(t("feed.viewer.no_media"));
      return;
    }
    try {
      setDownloading(true);
      // writeOnly: saving needs "Add Photos Only", which iOS grants far more
      // readily than full library access — and reading the user's photos is
      // not something this button has any business asking for.
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) {
        Alert.alert(
          t("feed.viewer.save_title"),
          t("feed.viewer.permission_needed"),
          [
            { text: t("feed.viewer.not_now"), style: "cancel" },
            { text: t("common.open_settings"), onPress: () => Linking.openSettings() },
          ]
        );
        return;
      }
      const clean = url.split("?")[0];
      const ext = videoUrl
        ? "mp4"
        : clean.match(/\.(jpg|jpeg|png|gif|webp)$/i)?.[1] || "jpg";
      const dest = new File(Paths.cache, `skatehive-${post.permlink}.${ext}`);
      if (dest.exists) dest.delete();
      const file = await File.downloadFileAsync(url, dest);
      await MediaLibrary.saveToLibraryAsync(file.uri);
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      say(t("feed.viewer.saved"));
    } catch (e) {
      // The message matters: this failed silently for a while, and "it didn't
      // work" is not enough to tell a gateway timeout from a permission problem.
      say(e instanceof Error ? e.message : t("feed.viewer.download_failed"));
    } finally {
      setDownloading(false);
    }
  }, [downloading, videoUrl, images, imageIndex, post.permlink, onToast]);

  return (
    <View style={{ width, height, backgroundColor: "#000" }}>
      {/* Media */}
      {videoUrl ? (
        <>
          {/* Fills the screen like the Videos tab — one full-screen behaviour
              across both players (#33). Crops non-vertical clips at the edges. */}
          <VideoView
            style={StyleSheet.absoluteFill}
            player={player}
            contentFit="cover"
            nativeControls={false}
            onFirstFrameRender={() => setHasFrames(true)}
          />
          {/* Matches the video's fit, so there's no jump from a letterboxed
              poster to full-bleed video. */}
          {poster && (!isActive || !hasFrames) && (
            <SizedImage uri={poster} width={width} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} />
          )}
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={handleTap}
            onLongPress={() => setHolding(true)}
            onPressOut={() => setHolding(false)}
            // 500ms, not less: double-tap-to-vote waits ~280ms to tell one tap
            // from two, so a shorter hold threshold fires the long press on the
            // first tap of a slow double-tap and the vote never registers.
            delayLongPress={500}
          />
        </>
      ) : images.length > 0 ? (
        <FlatList
          style={{ width, height }}
          data={images}
          keyExtractor={(uri, i) => `${uri}-${i}`}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) =>
            setImageIndex(Math.round(e.nativeEvent.contentOffset.x / width))
          }
          renderItem={({ item: uri }) => (
            <Pressable onPress={handleTap} style={[styles.center, { width, height }]}>
              <SizedImage
                uri={uri}
                width={width}
                style={{ width, height }}
                contentFit="contain"
                transition={0}
              />
            </Pressable>
          )}
        />
      ) : (
        <Pressable style={[StyleSheet.absoluteFill, styles.center]} onPress={handleTap}>
          <Ionicons name="image-outline" size={64} color={theme.colors.muted} />
        </Pressable>
      )}

      {/* "$" burst on top of media */}
      <DollarBurst ref={burstRef} />

      {/* Top bar: author + close */}
      <SafeAreaView edges={["top"]} style={styles.topBar} pointerEvents="box-none">
        <Pressable style={styles.author} onPress={() => onOpenProfile(post.author)} hitSlop={8}>
          <Image source={{ uri: avatarUrl }} style={styles.avatar} transition={0} />
          <Text style={styles.username}>@{post.author}</Text>
          {payout ? <Text style={styles.balance}> +{payout}</Text> : null}
        </Pressable>
        <Pressable style={styles.closeButton} onPress={onClose} hitSlop={12}>
          <Ionicons name="close" size={26} color="#fff" />
        </Pressable>
      </SafeAreaView>

      {/* Image carousel dots */}
      {!videoUrl && images.length > 1 && (
        <View style={styles.dots} pointerEvents="none">
          {images.map((_, i) => (
            <View key={i} style={[styles.dot, i === imageIndex && styles.dotActive]} />
          ))}
        </View>
      )}

      {/* Caption — tap to expand/collapse (Instagram-style) */}
      {caption ? (
        <Pressable
          style={[styles.caption, captionExpanded && styles.captionExpanded]}
          onPress={() => setCaptionExpanded((e) => !e)}
        >
          {captionExpanded ? (
            <ScrollView
              style={{ maxHeight: height * 0.42 }}
              showsVerticalScrollIndicator={false}
              nestedScrollEnabled
            >
              <Text style={styles.captionText}>{caption}</Text>
              <Text style={styles.captionToggle}>{t("feed.viewer.caption_less")}</Text>
            </ScrollView>
          ) : (
            <>
              <Text style={styles.captionText} numberOfLines={2}>
                {caption}
              </Text>
              {(caption.length > 80 || caption.includes("\n")) && (
                <Text style={styles.captionToggle}>{t("feed.viewer.caption_more")}</Text>
              )}
            </>
          )}
        </Pressable>
      ) : null}

      <VideoActionRail
        isLiked={isLiked}
        voteCount={voteCount}
        isVoting={isVoting}
        commentCount={post.children ?? 0}
        onVote={isOwn || isLiked ? undefined : () => onVote(post)}
        onComment={() => onComment(post)}
        onShare={() => onShare(post)}
        // Back in the rail: behind an ActionSheet neither row did anything,
        // because that sheet is a Modal inside this Modal and its action runs
        // once it unmounts — the same nesting that wedged #38. Moving saving
        // off the rail needs a sheet that isn't a second modal, so it stays put
        // until then (#47).
        onDownload={isOwn ? handleDownload : undefined}
        isDownloading={downloading}
        isMuted={isMuted}
        onToggleMute={videoUrl ? () => setMuted(!isMuted) : undefined}
      />
    </View>
  );
}

// ─── The viewer (full-screen modal over the profile) ──────────────────────────
interface ViewerProps {
  posts: any[];
  initialIndex: number;
  hasMore: boolean;
  onLoadMore: () => void;
  /** Leaves the viewer — the route's back, not a modal's dismiss. */
  onClose: () => void;
}

export function ImmersivePostViewer({
  posts,
  initialIndex,
  hasMore,
  onLoadMore,
  onClose,
}: ViewerProps) {
  const { width, height } = useWindowDimensions();
  const router = useRouter();
  const { username, session } = useAuth();
  const { showToast } = useToast();

  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [likedStates, setLikedStates] = useState<Record<string, boolean>>({});
  const [voteCountStates, setVoteCountStates] = useState<Record<string, number>>({});
  const [votingStates, setVotingStates] = useState<Record<string, boolean>>({});
  const votingLockRef = useRef<Record<string, boolean>>({});
  const [conversationPost, setConversationPost] = useState<any | null>(null);

  const canVote = !!username && username !== "SPECTATOR";

  // Mounting is what "opening" means now, so the initial index only needs
  // applying if the caller changes it under us.
  useEffect(() => {
    setCurrentIndex(initialIndex);
  }, [initialIndex]);

  const voteOverrides = useVoteOverrides();

  // Seed liked/vote-count state from the posts' on-chain votes, corrected by
  // this session's votes — the profile query these posts come from is its own
  // snapshot and lags a vote cast on another screen (#48).
  useEffect(() => {
    const liked: Record<string, boolean> = {};
    const counts: Record<string, number> = {};
    posts.forEach((p) => {
      const key = postKey(p);
      const state = resolveVoteState(voteOverrides, p, username, p.net_votes ?? 0);
      liked[key] = state.isLiked;
      counts[key] = state.voteCount;
    });
    setLikedStates(liked);
    setVoteCountStates(counts);
  }, [posts, username, voteOverrides]);

  // Right-swipe that starts at the left edge, wrapping the list rather than
  // overlaying it — an overlay strip swallows the touch before the pager sees
  // it, which made a vertical drag near that edge feel broken. Here the pan
  // only takes over for a clearly horizontal drag (activeOffsetX), gives up on
  // a mostly vertical one (failOffsetY), and ignores anything that didn't start
  // within EDGE of the left side. runOnJS puts the callbacks on the JS thread,
  // so onClose and the flag below are plain JS.
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      if (viewableItems.length > 0) setCurrentIndex(viewableItems[0].index ?? 0);
    }
  ).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60 }).current;

  // Same as the Videos tab: viewability can leave the index on a post you flew
  // past, and then nothing plays. The scroll offset says where you landed.
  const settleOnIndex = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const index = Math.round(e.nativeEvent.contentOffset.y / height);
      setCurrentIndex(Math.max(0, Math.min(posts.length - 1, index)));
    },
    [height, posts.length]
  );

  const handleVote = useCallback(
    async (post: any) => {
      const key = postKey(post);
      if (!canPost(session)) {
        showToast(t("common.please_login_first"), "error");
        return;
      }
      if (votingLockRef.current[key]) return;
      votingLockRef.current[key] = true;

      const wasLiked = likedStates[key];
      const prevCount = voteCountStates[key] ?? 0;
      // A vote is final here too — see the Videos tab and the feed card.
      if (wasLiked) {
        votingLockRef.current[key] = false;
        return;
      }
      try {
        setVotingStates((p) => ({ ...p, [key]: true }));
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        setLikedStates((p) => ({ ...p, [key]: true }));
        setVoteCountStates((p) => ({ ...p, [key]: prevCount + 1 }));
        await castVote(session!, post.author, post.permlink, 10000);
        recordVote(post.author, post.permlink, 10000);
        showToast(t("feed.viewer.voted_toast"), "success");
      } catch (error) {
        setLikedStates((p) => ({ ...p, [key]: wasLiked }));
        setVoteCountStates((p) => ({ ...p, [key]: prevCount }));
        showToast(error instanceof Error ? error.message : t("common.error.vote_failed"), "error");
      } finally {
        votingLockRef.current[key] = false;
        setVotingStates((p) => ({ ...p, [key]: false }));
      }
    },
    [session, likedStates, voteCountStates, showToast]
  );

  const handleComment = useCallback((post: any) => setConversationPost(post), []);

  const handleShare = useCallback(async (post: any) => {
    try {
      const url = `https://skatehive.app/@${post.author}/${post.permlink}`;
      await Share.share({
        message: post.title ? `${post.title}\n\n${url}` : `${t("feed.viewer.share_message")}\n\n${url}`,
        url,
      });
    } catch {}
  }, []);

  const handleOpenProfile = useCallback(
    (author: string) => {
      onClose();
      router.push(`/(tabs)/profile?username=${author}`);
    },
    [onClose, router]
  );

  const renderItem = useCallback(
    ({ item, index }: { item: any; index: number }) => {
      if (isPrivatePost(item)) {
        return (
          <View style={{ width, height, justifyContent: "center" }}>
            <PrivatePostCard post={item} />
            <SafeAreaView edges={["top"]} style={styles.topBar} pointerEvents="box-none">
              <Pressable accessibilityRole="button" style={styles.closeButton} onPress={onClose} hitSlop={12}>
                <Ionicons name="close" size={26} color="#fff" />
              </Pressable>
            </SafeAreaView>
          </View>
        );
      }
      const key = postKey(item);
      return (
        <ImmersivePostItem
          post={item}
          isActive={index === currentIndex && !conversationPost}
          width={width}
          height={height}
          isLiked={likedStates[key] ?? false}
          voteCount={voteCountStates[key] ?? 0}
          isVoting={votingStates[key] ?? false}
          canVote={canVote}
          isOwn={!!username && String(item.author).toLowerCase() === username.toLowerCase()}
          onVote={handleVote}
          onComment={handleComment}
          onShare={handleShare}
          onClose={onClose}
          onOpenProfile={handleOpenProfile}
          onToast={showToast}
        />
      );
    },
    [
      currentIndex, conversationPost, width, height, likedStates,
      voteCountStates, votingStates, canVote, username, handleVote, handleComment,
      handleShare, onClose, handleOpenProfile, showToast,
    ]
  );

  return (
    <SafeAreaProvider>
        <View style={styles.container}>
        <FlatList
          data={posts}
          keyExtractor={postKey}
          renderItem={renderItem}
          pagingEnabled
          showsVerticalScrollIndicator={false}
          snapToInterval={height}
          snapToAlignment="start"
          decelerationRate="fast"
          initialScrollIndex={Math.min(initialIndex, Math.max(0, posts.length - 1))}
          getItemLayout={(_, i) => ({ length: height, offset: height * i, index: i })}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          onMomentumScrollEnd={settleOnIndex}
          onScrollEndDrag={settleOnIndex}
          onEndReached={hasMore ? onLoadMore : undefined}
          onEndReachedThreshold={0.8}
          removeClippedSubviews
          maxToRenderPerBatch={2}
          windowSize={3}
          initialNumToRender={2}
        />
        </View>

        {conversationPost && (
          <FullConversationDrawer
            visible={!!conversationPost}
            onClose={() => setConversationPost(null)}
            author={conversationPost.author}
            permlink={conversationPost.permlink}
            partial
          />
        )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000" },
  center: { alignItems: "center", justifyContent: "center" },
  topBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing.md,
    zIndex: 10,
  },
  author: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  avatar: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: theme.colors.primary },
  username: {
    color: "#fff",
    fontFamily: theme.fonts.bold,
    fontSize: 15,
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
  },
  balance: {
    color: theme.colors.primary,
    fontSize: 15,
    fontFamily: theme.fonts.bold,
    textShadowColor: "rgba(0,0,0,0.8)",
    textShadowOffset: { width: 1, height: 1 },
    textShadowRadius: 3,
  },
  closeButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  dots: {
    position: "absolute",
    top: 90,
    alignSelf: "center",
    flexDirection: "row",
    gap: 5,
    zIndex: 10,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.4)" },
  dotActive: { backgroundColor: theme.colors.primary, width: 7, height: 7, borderRadius: 3.5 },
  caption: {
    position: "absolute",
    left: theme.spacing.md,
    right: 80,
    bottom: 40,
  },
  captionExpanded: {
    right: theme.spacing.md,
    backgroundColor: "rgba(0,0,0,0.4)",
    borderRadius: 10,
    padding: 10,
  },
  captionText: {
    color: "#fff",
    fontSize: 14,
    lineHeight: 19,
    textShadowColor: "rgba(0,0,0,0.7)",
    textShadowRadius: 4,
  },
  captionToggle: {
    color: theme.colors.primary,
    fontFamily: theme.fonts.bold,
    fontSize: 13,
    marginTop: 4,
  },
});
