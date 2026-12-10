import { isPrivatePost } from "~/lib/private-post";
import { privateCover } from "~/components/Feed/PrivatePost";
import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  View,
  ScrollView,
  ActivityIndicator,
  Pressable,
  RefreshControl,
  StyleSheet,
  FlatList,
  Dimensions,
  Animated,
  Alert,
  ViewToken,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Text } from "~/components/ui/text";
import { useAuth } from "~/lib/auth-provider";
import { ProfileSpectatorInfo } from "~/components/SpectatorMode/ProfileSpectatorInfo";
import { PostCard } from "~/components/Feed/PostCard";
import { LoadingScreen } from "~/components/ui/LoadingScreen";
import { FollowersModal } from "~/components/Profile/FollowersModal";
import { EditProfileModal } from "~/components/Profile/EditProfileModal";
import { InstagramHandleModal } from "~/components/Instagram/InstagramHandleModal";
import {
  getIgHandle,
  setIgHandle as setIgHandleApi,
  deleteIgHandle,
  hasEligibleHiveAccount,
  isCrossPostEnabled,
  setCrossPostEnabled,
} from "~/lib/instagram";
import { useToast } from "~/lib/toast-provider";
import { theme } from "~/lib/theme";
import { t } from "~/lib/i18n";
import { HIVE_AVATAR_URL } from "~/lib/constants";
import useHiveAccount from "~/lib/hooks/useHiveAccount";
import { useUserComments } from "~/lib/hooks/useUserComments";
import { convertVestToHive, isMissingAccountError } from "~/lib/hive-utils";
import { loadUserbaseSession } from "~/lib/userbase/session-store";
import { getSession } from "~/lib/userbase/api";
import { canPost } from "~/lib/posting";
import * as Haptics from "expo-haptics";
import { extractMediaFromBody, filterDeletedPosts, formatPayout, metadataImageUrl } from "~/lib/utils";
import { Image } from "expo-image";
import { SizedImage } from "~/components/ui/SizedImage";
import { GridVideoTile, createTileVisibility } from "~/components/Profile/GridVideoTile";
import { ProfileHeader } from "~/components/Profile/ProfileHeader";
import { setViewerPayload, updateViewerPosts } from "~/lib/viewer-store";
import { ActionSheet, type ActionSheetItem } from "~/components/ui/ActionSheet";

const GRID_COLS = 3;
const GRID_GAP = 2;
const SCREEN_WIDTH = Dimensions.get('window').width;

// Skeleton grid shown while posts load
const SkeletonTile = React.memo(({ size, delay }: { size: number; delay: number }) => {
  const opacity = useRef(new Animated.Value(0.3)).current;

  useEffect(() => {
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.6, duration: 800, delay, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.3, duration: 800, useNativeDriver: true }),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, []);

  return <Animated.View style={{ width: size, height: size, backgroundColor: theme.colors.secondaryCard, opacity }} />;
});

const GridSkeleton = ({ tileSize }: { tileSize: number }) => (
  <View style={skeletonStyles.container}>
    {Array.from({ length: 12 }).map((_, i) => (
      <SkeletonTile key={i} size={tileSize} delay={(i % 3) * 150} />
    ))}
  </View>
);

const skeletonStyles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
  },
});

export default function ProfileScreen() {
  const { username: currentUsername, logout, session, followingList, updateUserRelationship } =
    useAuth();
  const { showToast } = useToast();
  const params = useLocalSearchParams();
  const [followersModalVisible, setFollowersModalVisible] = useState(false);
  const [editProfileVisible, setEditProfileVisible] = useState(false);
  const [settingsMenuVisible, setSettingsMenuVisible] = useState(false);
  // Instagram handle management — only for accounts with an eligible (>=100 HP)
  // Hive account (key accounts, or email accounts with an eligible attached Hive).
  const [igEligible, setIgEligible] = useState(false);
  const [igModalVisible, setIgModalVisible] = useState(false);
  const [igHandle, setIgHandleState] = useState("");
  const [igSaving, setIgSaving] = useState(false);
  const [igCrossPost, setIgCrossPost] = useState(true);
  useEffect(() => {
    let cancelled = false;
    hasEligibleHiveAccount(session).then((ok) => {
      if (!cancelled) setIgEligible(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [session?.username]);
  const [modalType, setModalType] = useState<'followers' | 'following' | 'muted'>('followers');
  const [profileTab, setProfileTab] = useState<'grid' | 'posts'>('grid');
  const [isFollowLoading, setIsFollowLoading] = useState(false);
  // Hive Power of the account being viewed — not necessarily the signed-in one.
  // Uses the same definition as the Instagram gate (the account's own
  // vesting_shares), so the two never disagree for your own profile.
  const [hivePower, setHivePower] = useState<number | null>(null);
  // A lite account's picture comes from SkateHive's own server: it has no Hive
  // account, so images.hive.blog 404s for its handle.
  const [liteAvatar, setLiteAvatar] = useState<string | null>(null);
  // Which tiles are on screen, for the one clip that plays inline. Kept out of
  // state on purpose: as state it re-created renderGridItem on every scroll
  // tick, which re-rendered every tile in the window (see GridVideoTile).
  const tileVisibility = useRef(createTileVisibility()).current;
  // Measured height of the profile header above the grid, for getItemLayout.
  const gridHeaderHeightRef = useRef(0);
  // Budget for automatic page fetches that fill the grid (see auto-fill effect)
  const autoFillPagesRef = useRef(0);

  const onViewableGridItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      const permlinks = viewableItems
        .filter(item => item.isViewable && item.item)
        .map(item => item.item.permlink);
      tileVisibility.update(permlinks);
    }
  ).current;

  const gridViewabilityConfig = useRef({
    viewAreaCoveragePercentThreshold: 30,
    minimumViewTime: 150,
  }).current;

  // Reset UI state when navigating between profiles
  const profileUsername = (params.username as string) || currentUsername;
  const isSpectator = profileUsername === "SPECTATOR";

  const isLiteOwnProfile =
    session?.kind === "userbase" && profileUsername === currentUsername;
  useEffect(() => {
    if (!isLiteOwnProfile || !currentUsername) return;
    let cancelled = false;
    // The stored copy is whatever the server said at login and is never
    // updated, so an avatar assigned afterwards would never show. Ask the
    // server, fall back to the copy.
    loadUserbaseSession().then(async (s) => {
      if (cancelled || !s?.user) return;
      setLiteAvatar(s.user.avatar_url);
      try {
        const fresh = await getSession(s.token);
        if (cancelled || !fresh?.success || !fresh.user) return;
        setLiteAvatar(fresh.user.avatar_url);
      } catch {
        // Offline or the endpoint is unhappy — the stored copy still stands.
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isLiteOwnProfile, currentUsername]);
  useEffect(() => {
    setFollowersModalVisible(false);
    setEditProfileVisible(false);
    setSettingsMenuVisible(false);
    setProfileTab('grid');
    autoFillPagesRef.current = 0;
  }, [profileUsername]);

  const { hiveAccount, isLoading: isLoadingProfile, error, errorText, refetch: refetchAccount } =
    useHiveAccount(profileUsername);
  // A lite account with nothing on chain yet: its handle would only make the
  // node answer "account does not exist" (#61). The `!hiveAccount` half matters
  // as much as the session half: once the crew sponsors the account it does
  // exist, the profile below stops showing the explainer, and its posts have to
  // be fetched like anyone else's. Same condition as that render, deliberately.
  // And a node being down is not the same as an account not existing, or the
  // lite card would replace the grid for a sponsored user on a flaky connection.
  const accountIsMissing = !hiveAccount && (!error || isMissingAccountError(error));
  const liteWithoutHiveAccount = isLiteOwnProfile && accountIsMissing;
  const {
    posts: userPosts,
    isLoading: isLoadingPosts,
    loadNextPage,
    hasMore,
    refresh: refreshPosts,
  } = useUserComments(
    liteWithoutHiveAccount ? null : profileUsername,
    !!currentUsername && profileUsername === currentUsername
  );

  // Get thumbnail for a post — checks multiple sources
  const getPostThumbnail = useCallback((post: any): string | null => {
    let metadata: any = {};
    try {
      metadata = typeof post.json_metadata === 'string'
        ? JSON.parse(post.json_metadata)
        : (post.json_metadata || {});
    } catch {}

    // 1. Try json_metadata images (most reliable, set by posting apps)
    const metaImage = metadataImageUrl(metadata);
    if (metaImage) return metaImage;

    // 2. Try 3speak / video app thumbnail from json_metadata.video
    if (metadata?.video?.info?.snaphash) {
      return `https://threespeakvideo.b-cdn.net/${metadata.video.info.snaphash}/thumbnails/default.png`;
    }
    if (metadata?.video?.info?.thumbnail) {
      return metadata.video.info.thumbnail;
    }

    // 3. Parse body for markdown images
    const media = extractMediaFromBody(post.body);
    const img = media.find((m: any) => m.type === 'image');
    if (img) return img.url;

    // 4. Extract YouTube thumbnail from embed URLs in body
    const ytMatch = post.body?.match(
      /(?:youtube\.com\/embed\/|youtube-nocookie\.com\/embed\/|youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]+)/
    );
    if (ytMatch) return `https://img.youtube.com/vi/${ytMatch[1]}/hqdefault.jpg`;

    // 5. Try direct image URLs in body (not in markdown syntax)
    const directUrl = post.body?.match(
      /(https?:\/\/[^\s)"']+\.(?:png|jpe?g|gif|webp))(?=$|\s|[)"'])/i
    );
    if (directUrl) return directUrl[1];

    return null;
  }, []);

  // Check if a post has any media (image or video)
  const postHasMedia = useCallback((post: any): boolean => {
    // Check json_metadata.image
    try {
      const metadata = typeof post.json_metadata === 'string'
        ? JSON.parse(post.json_metadata)
        : post.json_metadata;
      if (metadata?.image?.length > 0) return true;
    } catch {}

    // Check body for media
    const media = extractMediaFromBody(post.body);
    if (media.length > 0) return true;

    // Check for direct image/video URLs
    const hasDirectMedia = /(https?:\/\/[^\s)"']+\.(?:png|jpe?g|gif|webp|mp4|mov|m4v|m3u8))(?=$|\s|[)"'])/i
      .test(post.body || '');
    return hasDirectMedia;
  }, []);

  // Hide deleted/tombstoned posts everywhere on the profile.
  const visiblePosts = useMemo(() => filterDeletedPosts(userPosts), [userPosts]);

  // Filter posts to only those with media for the grid view
  const gridPosts = useMemo(() =>
    visiblePosts.filter(post => isPrivatePost(post) || postHasMedia(post)),
    [visiblePosts, postHasMedia]
  );

  // Feed later pages through to the viewer while it's open. It scrolls past the
  // end and calls loadNextPage, which lands here — and without this the store
  // would still hold the list as it was when the tile was tapped.
  useEffect(() => {
    updateViewerPosts(gridPosts, hasMore);
  }, [gridPosts, hasMore]);

  // Auto-fill the grid until it has enough items to be scrollable (~5 rows).
  // Without this, short first pages leave the list unscrollable and onEndReached
  // never fires again (its first call lands while isLoading is true and is
  // swallowed by loadNextPage's guard), so the grid stays stuck until a
  // pull-to-refresh gesture re-triggers it.
  // Capped at MAX_AUTO_FILL_PAGES so profiles with mostly text-only posts
  // (no media = no grid items) can't fetch forever — the unbounded version
  // of this loop previously caused OOM and RPC hammering.
  const MIN_GRID_ITEMS = 15;
  const MAX_AUTO_FILL_PAGES = 4;
  useEffect(() => {
    if (
      profileTab === 'grid' &&
      !isLoadingPosts &&
      hasMore &&
      userPosts.length > 0 &&
      gridPosts.length < MIN_GRID_ITEMS &&
      autoFillPagesRef.current < MAX_AUTO_FILL_PAGES
    ) {
      autoFillPagesRef.current += 1;
      loadNextPage();
    }
  }, [profileTab, isLoadingPosts, hasMore, gridPosts.length, userPosts.length, loadNextPage]);

  // Render grid item
  const tileSize = (SCREEN_WIDTH - GRID_GAP * (GRID_COLS - 1)) / GRID_COLS;

  // Every row is a square tile plus the row gap, so the list never has to
  // measure cells and can place the render window exactly. The header sits in
  // the same content container, so offsets start after it (and its gap).
  const getGridItemLayout = useCallback(
    (_: any, rowIndex: number) => ({
      length: tileSize,
      offset: gridHeaderHeightRef.current + GRID_GAP + rowIndex * (tileSize + GRID_GAP),
      index: rowIndex,
    }),
    [tileSize]
  );

  // The one clip that plays inline in the grid; every other video is a still.
  const firstVideoPermlink = useMemo(() => {
    const first = gridPosts.find(
      (p: any) => p?.body && extractMediaFromBody(p.body).some((m: any) => m.type === 'video')
    );
    return first?.permlink ?? null;
  }, [gridPosts]);

  // Tapping any tile opens the immersive post viewer at that post. The list
  // goes through the store because route params can only carry strings, and
  // this is a loaded page of posts plus the callback that fetches the next.
  // Read through a ref so the handler stays the same function across pages
  // and the memoized tiles don't re-render every time one loads.
  const gridStateRef = useRef({ gridPosts, hasMore, loadNextPage });
  gridStateRef.current = { gridPosts, hasMore, loadNextPage };
  const openViewerAt = useCallback((index: number) => {
    const { gridPosts, hasMore, loadNextPage } = gridStateRef.current;
    setViewerPayload({
      posts: gridPosts,
      initialIndex: index,
      hasMore,
      onLoadMore: loadNextPage,
    });
    router.push('/post-viewer');
  }, []);

  const renderGridItem = useCallback(({ item, index }: { item: any; index: number }) => {
    if (isPrivatePost(item)) return (
      <Pressable accessibilityLabel={t("private.title")} onPress={() => openViewerAt(index)} style={[styles.gridTile, { width:tileSize, height:tileSize }]}>
        <Image source={privateCover} style={{width:"100%",height:"100%"}} />
      </Pressable>
    );
    if (!item?.body) {
      return <View style={[styles.gridTile, { width: tileSize, height: tileSize }]} />;
    }
    const media = extractMediaFromBody(item.body);
    const videoMedia = media.find((m: any) => m.type === 'video');

    // Earnings, bottom-left: the video badge already owns the other corner.
    // Hidden at zero — a grid of $0.00 makes a profile look dead. Bare text,
    // no chip: at three tiles per row the container was most of what you saw.
    const payout = formatPayout(item);
    const isVideo = !!videoMedia;
    const earnings =
      payout || isVideo ? (
        <View style={styles.gridEarnings} pointerEvents="none">
          {isVideo && (
            <Ionicons
              name="play-outline"
              size={13}
              color={theme.colors.primary}
              style={styles.gridPlayIcon}
            />
          )}
          {payout ? <Text style={styles.gridEarningsText}>{payout}</Text> : null}
        </View>
      ) : null;

    // Video posts show a still (their poster, or a frame extracted locally);
    // only the first video in the grid plays inline (see GridVideoTile).
    if (videoMedia) {
      return (
        <View>
          <GridVideoTile
            permlink={item.permlink}
            videoUrl={videoMedia.url}
            thumbnailUrl={getPostThumbnail(item)}
            size={tileSize}
            index={index}
            onPress={openViewerAt}
            autoplay={item.permlink === firstVideoPermlink}
            visibility={tileVisibility}
          />
          {earnings}
        </View>
      );
    }

    // Image/embed posts show thumbnail
    const thumb = getPostThumbnail(item);
    return (
      <Pressable
        style={[styles.gridTile, { width: tileSize, height: tileSize }]}
        onPress={() => openViewerAt(index)}
      >
        {thumb ? (
          <SizedImage
            uri={thumb}
            width={tileSize}
            style={styles.gridImage}
            contentFit="cover"
            recyclingKey={item.permlink}
          />
        ) : (
          <View style={styles.gridPlaceholder}>
            <Ionicons name="image-outline" size={28} color={theme.colors.muted} />
          </View>
        )}
        {earnings}
      </Pressable>
    );
  }, [tileSize, getPostThumbnail, firstVideoPermlink, tileVisibility, openViewerAt]);

  const handleLogout = async () => {
    try {
      await logout();
      router.push("/");
    } catch (error) {
      console.error("Error logging out:", error);
    }
  };

  const openInstagramSettings = async () => {
    setSettingsMenuVisible(false);
    setIgModalVisible(true);
    setIgCrossPost(await isCrossPostEnabled());
    if (session) {
      const { handle } = await getIgHandle(session);
      setIgHandleState(handle || "");
    }
  };

  const saveInstagram = async (handle: string) => {
    if (!session) return setIgModalVisible(false);
    try {
      setIgSaving(true);
      await setIgHandleApi(handle, session);
      setIgHandleState(handle);
      showToast(t("profile.ig.handle_saved"), "success");
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("profile.ig.save_error"), "error");
    } finally {
      setIgSaving(false);
      setIgModalVisible(false);
    }
  };

  const removeInstagram = async () => {
    if (!session) return setIgModalVisible(false);
    try {
      setIgSaving(true);
      await deleteIgHandle(session);
      setIgHandleState("");
    } finally {
      setIgSaving(false);
      setIgModalVisible(false);
    }
  };

  // Own vesting converted to HP. The account is already loaded, so this only
  // costs the global-properties lookup convertVestToHive needs.
  useEffect(() => {
    const raw = hiveAccount?.vesting_shares;
    const vests = raw ? parseFloat(String(raw).split(' ')[0]) : 0;
    if (!vests) {
      setHivePower(null);
      return;
    }
    let cancelled = false;
    convertVestToHive(vests)
      .then((hp) => { if (!cancelled) setHivePower(hp); })
      .catch(() => { if (!cancelled) setHivePower(null); });
    return () => { cancelled = true; };
  }, [hiveAccount?.vesting_shares]);

  // "232 HP" means nothing to someone arriving from outside Hive, so the chip
  // explains itself on tap. The chip shows the *viewed* account's power, so the
  // copy can't talk about "your votes" on someone else's profile.
  const explainHivePower = () => {
    const isOwnProfile = profileUsername === currentUsername;
    Alert.alert(
      t("profile.hp.title"),
      isOwnProfile ? t("profile.hp.explain_own") : t("profile.hp.explain_other"),
      [{ text: t("common.got_it") }]
    );
  };

  const isFollowingProfile = followingList.includes(profileUsername ?? '');

  const handleFollowToggle = async () => {
    if (!session || !canPost(session)) {
      router.push('/login');
      return;
    }
    if (!profileUsername || isFollowLoading) return;

    const wasFollowing = isFollowingProfile;
    setIsFollowLoading(true);
    try {
      Haptics.impactAsync(
        wasFollowing ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Medium
      );
      // updateUserRelationship keeps followingList in sync, which is what the
      // button reads — calling setRelationship directly would leave the rest of
      // the app thinking otherwise.
      await updateUserRelationship(profileUsername, wasFollowing ? '' : 'blog');
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('profile.follow.error'),
        'error'
      );
    } finally {
      setIsFollowLoading(false);
    }
  };

  const handleFollowersPress = () => {
    if (profileUsername === "SPECTATOR") return;
    setModalType('followers');
    setFollowersModalVisible(true);
  };

  const handleFollowingPress = () => {
    if (profileUsername === "SPECTATOR") return;
    setModalType('following');
    setFollowersModalVisible(true);
  };

  const handleMutedPress = () => {
    if (profileUsername === "SPECTATOR") return;
    setModalType('muted');
    setFollowersModalVisible(true);
  };

  const renderProfileImage = () => {
    if (profileUsername === "SPECTATOR") {
      return (
        <Image
          source={require("../../assets/images/icon-android.png")}
          style={styles.spectatorLogo}
        />
      );
    }

    const profileImage = hiveAccount?.metadata?.profile?.profile_image;
    const hiveAvatarUrl = `${HIVE_AVATAR_URL}/${profileUsername}/avatar/small`;

    if (profileImage) {
      return (
        <Image
          source={{ uri: profileImage }}
          style={styles.profileImage}
        />
      );
    }

    // Use Hive avatar as fallback
    if (profileUsername && profileUsername !== "SPECTATOR") {
      return (
        <Image
          source={{ uri: hiveAvatarUrl }}
          style={styles.profileImage}
        />
      );
    }

    // Default icon as last resort
    return (
      <View style={styles.defaultAvatar}>
        <Ionicons
          name="person-outline"
          size={48}
          color={theme.colors.text}
        />
      </View>
    );
  };

  // Saving the profile is a chain write, and hivemind has not indexed it by the
  // time the modal closes: refetching right away reads the old profile straight
  // back, which is why saving appeared to do nothing until the user pulled down
  // themselves. One retry a couple of blocks later lands the new one.
  //
  // Declared here, above every early return below: the loading and lite paths
  // return before this point, so a hook further down runs on some renders and
  // not others, which is what "rendered more hooks than during the previous
  // render" means.
  const savedRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (savedRetryRef.current) clearTimeout(savedRetryRef.current);
    },
    []
  );

  // Only when there is nothing to show yet: pull-to-refresh and the post-save
  // refetch both set this, and replacing a filled profile with a full-screen
  // spinner mid-gesture is worse than a header that updates a moment later.
  if (isLoadingProfile && !hiveAccount) {
    return <LoadingScreen />;
  }

  // Email/lite account with no on-chain Hive account yet — reuse the spectator
  // profile look (logo + handle) with a short, lite-specific CTA instead of a
  // wall of text or a profile-fetch error.
  if (liteWithoutHiveAccount) {
    return (
      <View style={styles.container}>
        {/* A real profile header, not a notice: same avatar, same name row as
            everyone else's. Seeing the shape of the thing is what makes wanting
            your own account obvious — the panel below stands in for the grid
            until there is a way to list a lite account's posts.

            The handle leads here, not a display name: it's the name being
            claimed on Hive, and the card below talks about it by name. And the
            stats read zero rather than being hidden, because an empty stat is
            the point — it shows what a Hive account would start filling. */}
        <ProfileHeader
          avatar={
            <Image
              source={
                liteAvatar
                  ? { uri: liteAvatar }
                  : require("../../assets/images/icon-android.png")
              }
              style={styles.profileImage}
              contentFit="cover"
            />
          }
          displayName={currentUsername ?? ""}
          handle={currentUsername ?? ""}
          hpLabel="0 HP"
          hpAccessibilityLabel={t("profile.hp.a11y_zero")}
          onHpPress={explainHivePower}
          stats={[
            { value: 0, label: t("profile.stats.clips") },
            { value: 0, label: t("profile.stats.following") },
            { value: 0, label: t("profile.stats.followers") },
          ]}
        />

        {/* Stands in for the grid, in the same place the clips would be. */}
        <View style={styles.liteCard}>
        {/* Short on purpose: this screen is where someone lands, not where they
            study — the long version is one tap away in About. And it asks for
            nothing: the crew sponsors an account on the first post, so telling
            people to go and create one themselves would only burn the name the
            sponsorship is going to register (#63). */}
        <Text style={styles.liteTitle}>{t("profile.lite.title")}</Text>
        <Text style={styles.liteBody}>
          {t("profile.lite.body", { username: currentUsername ?? "" })}
        </Text>
        <Text style={styles.liteAvailable}>
          {t("profile.lite.sponsor", { username: currentUsername ?? "" })}
        </Text>

        <Pressable onPress={() => router.push("/about")} style={styles.liteLearnMore}>
          <Text style={styles.liteLearnMoreText}>{t("profile.lite.learn_more")}</Text>
        </Pressable>

          {/* handleLogout, not logout: it catches a failed sign-out and leaves
              for "/" afterwards. Calling the raw one left you on a profile you
              were no longer signed into. */}
          <Pressable onPress={handleLogout} style={styles.liteLogout}>
            <Text style={styles.liteLogoutText}>{t("profile.lite.logout")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // Only show error for non-SPECTATOR users when there's an actual error or missing account
  if (profileUsername !== "SPECTATOR" && (error || !hiveAccount)) {
    return (
      <View style={styles.errorContainer}>
        <Text style={styles.errorText}>
          {errorText || t("profile.error.load")}
        </Text>
      </View>
    );
  }

  // Render the profile header section
  const renderProfileHeader = () => (
    <View>
      <ProfileHeader
        avatar={renderProfileImage()}
        displayName={
          hiveAccount?.metadata?.profile?.name || hiveAccount?.name || profileUsername
        }
        handle={profileUsername ?? ""}
        location={hiveAccount?.metadata?.profile?.location}
        bio={hiveAccount?.metadata?.profile?.about}
        // Hidden until HP resolves, rather than showing a placeholder zero the
        // way a lite account does: here the number is coming, it is not absent.
        hpLabel={
          hivePower !== null && hivePower > 0 ? `${Math.round(hivePower)} HP` : null
        }
        hpAccessibilityLabel={
          hivePower !== null ? t("profile.hp.a11y", { n: Math.round(hivePower) }) : undefined
        }
        onHpPress={explainHivePower}
        trailingAction={
          !params.username && (
            <Pressable
              onPress={() => setSettingsMenuVisible(!settingsMenuVisible)}
              hitSlop={12}
              style={styles.gearIcon}
            >
              <Ionicons name="settings-outline" size={18} color={theme.colors.muted} />
            </Pressable>
          )
        }
        stats={[
          { value: gridPosts.length, label: t("profile.stats.clips") },
          {
            value: hiveAccount?.profile?.stats?.following || "0",
            label: t("profile.stats.following"),
            // A spectator has nobody to list, so the cell stays flat.
            onPress: isSpectator ? undefined : handleFollowingPress,
          },
          {
            value: hiveAccount?.profile?.stats?.followers || "0",
            label: t("profile.stats.followers"),
            onPress: isSpectator ? undefined : handleFollowersPress,
          },
        ]}
        // Follow lives only on someone else's profile — your own keeps Edit
        // Profile behind the gear, as before.
        footer={
          !!params.username && profileUsername !== currentUsername && !isSpectator && (
            <Pressable
              onPress={handleFollowToggle}
              disabled={isFollowLoading}
              style={({ pressed }) => [
                styles.followButton,
                isFollowingProfile ? styles.followButtonActive : styles.followButtonIdle,
                { opacity: isFollowLoading ? 0.5 : pressed ? 0.85 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={t(isFollowingProfile ? "profile.follow.a11y_unfollow" : "profile.follow.a11y_follow", { username: profileUsername ?? "" })}
              accessibilityState={{ selected: isFollowingProfile, disabled: isFollowLoading }}
            >
              <Text
                style={[
                  styles.followButtonText,
                  isFollowingProfile ? styles.followButtonTextActive : styles.followButtonTextIdle,
                ]}
              >
                {isFollowingProfile ? t("profile.follow.following") : t("profile.follow.follow")}
              </Text>
            </Pressable>
          )
        }
      />

      {/* Show Create Account CTA only for SPECTATOR */}
      {profileUsername === "SPECTATOR" && <ProfileSpectatorInfo />}

      {/* Tab Switcher */}
      {profileUsername !== "SPECTATOR" && (
        <View style={styles.tabBar}>
          <Pressable
            style={[styles.tab, profileTab === 'grid' && styles.tabActive]}
            onPress={() => setProfileTab('grid')}
          >
            <Ionicons
              name="grid-outline"
              size={20}
              color={profileTab === 'grid' ? theme.colors.primary : theme.colors.muted}
            />
          </Pressable>
          <Pressable
            style={[styles.tab, profileTab === 'posts' && styles.tabActive]}
            onPress={() => setProfileTab('posts')}
          >
            <Ionicons
              name="list-outline"
              size={20}
              color={profileTab === 'posts' ? theme.colors.primary : theme.colors.muted}
            />
          </Pressable>
        </View>
      )}
    </View>
  );

  // Render individual post item
  const renderPostItem = ({ item }: { item: any }) => (
    <PostCard
      key={item.permlink}
      post={item}
      currentUsername={currentUsername || ''}
    />
  );

  // Render separator between posts
  const renderSeparator = () => <View style={styles.postSeparator} />;

  // Render footer loading indicator
  const renderFooter = () => {
    if (!isLoadingPosts) return null;
    return (
      <View style={styles.loadingFooter}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </View>
    );
  };

  // Handle refresh
  const handleRefresh = () => {
    autoFillPagesRef.current = 0;
    refreshPosts();
    // The header is half of this screen. Pulling down used to refresh only the
    // grid, leaving avatar, bio and Hive Power frozen (#65).
    refetchAccount();
  };

  const handleProfileSaved = () => {
    // The account only: a bio or avatar edit leaves the grid untouched.
    refetchAccount();
    if (savedRetryRef.current) clearTimeout(savedRetryRef.current);
    savedRetryRef.current = setTimeout(() => refetchAccount(), 6000);
  };

  return (
    <View style={styles.container}>
      {profileUsername === "SPECTATOR" ? (
        <ScrollView
          style={styles.container}
          refreshControl={
            <RefreshControl refreshing={isLoadingPosts} onRefresh={handleRefresh} />
          }
          showsVerticalScrollIndicator={false}
        >
          {renderProfileHeader()}
        </ScrollView>
      ) : profileTab === 'grid' ? (
        <FlatList
          key="grid"
          data={gridPosts}
          renderItem={renderGridItem}
          keyExtractor={(item) => item.permlink}
          numColumns={GRID_COLS}
          columnWrapperStyle={{ gap: GRID_GAP }}
          ListHeaderComponent={
            <View onLayout={(e) => { gridHeaderHeightRef.current = e.nativeEvent.layout.height; }}>
              {renderProfileHeader()}
            </View>
          }
          getItemLayout={getGridItemLayout}
          ListFooterComponent={
            isLoadingPosts ? (
              <GridSkeleton tileSize={tileSize} />
            ) : null
          }
          ListEmptyComponent={
            !isLoadingPosts ? (
              <View style={styles.emptyContainer}>
                <Text style={styles.noPostsText}>{t("profile.empty.no_posts")}</Text>
              </View>
            ) : null
          }
          onEndReached={hasMore ? loadNextPage : undefined}
          onEndReachedThreshold={0.8}
          refreshControl={
            <RefreshControl refreshing={isLoadingPosts} onRefresh={handleRefresh} />
          }
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={true}
          initialNumToRender={12}
          maxToRenderPerBatch={9}
          windowSize={7}
          contentContainerStyle={{ gap: GRID_GAP }}
          onViewableItemsChanged={onViewableGridItemsChanged}
          viewabilityConfig={gridViewabilityConfig}
        />
      ) : (
        <FlatList
          key="posts"
          data={visiblePosts}
          renderItem={renderPostItem}
          keyExtractor={(item) => item.permlink}
          ListHeaderComponent={renderProfileHeader}
          ItemSeparatorComponent={renderSeparator}
          ListFooterComponent={renderFooter}
          ListEmptyComponent={
            !isLoadingPosts ? (
              <View style={styles.emptyContainer}>
                <Text style={styles.noPostsText}>{t("profile.empty.no_posts")}</Text>
              </View>
            ) : null
          }
          onEndReached={hasMore ? loadNextPage : undefined}
          onEndReachedThreshold={0.5}
          refreshControl={
            <RefreshControl refreshing={isLoadingPosts} onRefresh={handleRefresh} />
          }
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={true}
          initialNumToRender={5}
          maxToRenderPerBatch={3}
          windowSize={7}
          contentContainerStyle={styles.contentContainer}
        />
      )}

      {/* Followers/Following/Muted Modal */}
      {profileUsername !== "SPECTATOR" && (
        <FollowersModal
          visible={followersModalVisible}
          onClose={() => setFollowersModalVisible(false)}
          username={profileUsername || ''}
          type={modalType}
        />
      )}

      {/* Edit Profile Modal */}
      {!params.username && (
        <EditProfileModal
          visible={editProfileVisible}
          onClose={() => setEditProfileVisible(false)}
          currentProfile={hiveAccount?.metadata?.profile || {}}
          onSaved={handleProfileSaved}
        />
      )}

      {/* Settings action sheet (gear menu) */}
      <ActionSheet
        visible={settingsMenuVisible}
        onClose={() => setSettingsMenuVisible(false)}
        title={t("profile.settings.title")}
        subtitle={currentUsername ? `@${currentUsername}` : undefined}
        items={[
          {
            key: "edit",
            icon: "create-outline",
            title: t("profile.settings.edit_title"),
            subtitle: t("profile.settings.edit_subtitle"),
            variant: "primary",
            onPress: () => {
              setEditProfileVisible(true);
            },
          },
          ...(igEligible
            ? [
                {
                  key: "instagram",
                  icon: "logo-instagram",
                  title: "Instagram",
                  subtitle: t("profile.settings.ig_subtitle"),
                  variant: "secondary",
                  onPress: () => {
                    openInstagramSettings();
                  },
                } as ActionSheetItem,
              ]
            : []),
          {
            key: "logout",
            icon: "log-out-outline",
            title: t("profile.settings.logout_title"),
            subtitle: currentUsername ? t("profile.settings.logout_subtitle", { username: currentUsername }) : t("profile.settings.logout_subtitle_anon"),
            variant: "danger",
            onPress: () => {
              handleLogout();
            },
          },
        ]}
      />

      <InstagramHandleModal
        visible={igModalVisible}
        initialHandle={igHandle}
        saving={igSaving}
        onSave={saveInstagram}
        onRemove={removeInstagram}
        onClose={() => setIgModalVisible(false)}
        showCrossPostToggle
        crossPostEnabled={igCrossPost}
        onCrossPostChange={(enabled) => {
          setIgCrossPost(enabled);
          setCrossPostEnabled(enabled);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  contentContainer: {
    paddingHorizontal: theme.spacing.md,
  },
  gearIcon: {
    padding: theme.spacing.xs,
  },
  followButton: {
    minHeight: 36,
    borderRadius: theme.borderRadius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  followButtonIdle: {
    backgroundColor: theme.colors.primary,
  },
  followButtonActive: {
    backgroundColor: 'transparent',
    borderWidth: 1.5,
    borderColor: theme.colors.border,
  },
  followButtonText: {
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSizes.sm,
  },
  followButtonTextIdle: {
    color: theme.colors.black,
  },
  followButtonTextActive: {
    color: theme.colors.muted,
  },
  spectatorAvatar: {
    width: 96,
    height: 96,
    borderRadius: theme.borderRadius.full,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  spectatorLogo: {
    width: 96,
    height: 96,
    borderRadius: theme.borderRadius.full,
    borderWidth: 2,
    borderColor: theme.colors.primary,
  },
  profileImage: {
    width: 96,
    height: 96,
    borderRadius: theme.borderRadius.full,
    borderWidth: 4,
    borderColor: theme.colors.background,
  },
  defaultAvatar: {
    width: 96,
    height: 96,
    borderRadius: theme.borderRadius.full,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 4,
    borderColor: theme.colors.background,
  },
  statsContainer: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: theme.colors.card,
    padding: theme.spacing.md,
    borderRadius: theme.borderRadius.md,
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  powerStatsContainer: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: theme.colors.card,
    padding: theme.spacing.md,
    borderRadius: theme.borderRadius.md,
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  feedContainer: {
    gap: theme.spacing.md,
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.md,
  },
  postSeparator: {
    height: 0,
    marginVertical: theme.spacing.md,
    borderTopWidth: 1,
    borderTopColor: theme.colors.muted,
  },
  noPostsText: {
    textAlign: 'center',
    color: theme.colors.muted,
    fontFamily: theme.fonts.regular,
  },
  loadingFooter: {
    padding: theme.spacing.lg,
    alignItems: 'center',
  },
  emptyContainer: {
    padding: theme.spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Tab bar
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: theme.spacing.sm + 2,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabActive: {
    borderBottomColor: theme.colors.primary,
  },
  // Grid
  gridTile: {
    overflow: 'hidden',
    backgroundColor: theme.colors.secondaryCard,
  },
  gridImage: {
    width: '100%',
    height: '100%',
  },
  // Sits where the grid would be, so the screen reads as a profile with its
  // content area explained rather than as an error page.
  liteCard: {
    flex: 1,
    paddingTop: theme.spacing.xl,
    paddingHorizontal: theme.spacing.md,
    alignItems: 'center',
  },
  liteAvailable: {
    color: theme.colors.primary,
    fontFamily: theme.fonts.default,
    fontSize: theme.fontSizes.sm,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: 32,
    marginTop: theme.spacing.sm,
  },
  liteTitle: {
    color: theme.colors.white,
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSizes.md,
    marginTop: theme.spacing.md,
  },
  liteBody: {
    color: theme.colors.muted,
    fontFamily: theme.fonts.default,
    fontSize: theme.fontSizes.sm,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: 32,
    marginTop: theme.spacing.sm,
  },
  liteLogout: {
    marginTop: theme.spacing.lg,
  },
  liteLogoutText: {
    color: theme.colors.primary,
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSizes.md,
  },
  liteLearnMore: {
    marginTop: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  liteLearnMoreText: {
    color: theme.colors.primary,
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSizes.sm,
  },
  gridEarnings: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  gridPlayIcon: {
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  gridEarningsText: {
    color: theme.colors.primary,
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSizes.xxs,
    // No pill behind it, so the shadow is what keeps it readable over a light
    // frame of the photo.
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  gridPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.secondaryCard,
  },
  gridVideoIcon: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 10,
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background,
  },
  errorText: {
    color: theme.colors.text,
    fontFamily: theme.fonts.regular,
  },
});
