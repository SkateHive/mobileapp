import React, { useCallback, useState, useEffect, useMemo, useRef } from "react";
import { HIVE_AVATAR_URL } from "~/lib/constants";
import { useSoftPostOverlay } from "~/lib/userbase/soft-post-context";
import { FontAwesome } from "@expo/vector-icons";
import { ArrowUp, Check } from "lucide-react-native";
import * as Haptics from "expo-haptics";
import {
  Pressable,
  View,
  ActivityIndicator,
  StyleSheet,
  Modal,
  TextInput,
  ScrollView,
} from "react-native";
import { Image } from "expo-image";
import { router } from "expo-router";
import { canPost, castVote, submitReport } from "~/lib/posting";
import { useAuth } from "~/lib/auth-provider";
import { useVoteValue } from "~/lib/hooks/useVoteValue";
import { useViewportTracker, useIsItemVisible } from "~/lib/ViewportTracker";
import { Text } from "../ui/text";
import { VotingSlider } from "../ui/VotingSlider";
import { CoachTip } from "~/components/onboarding/Coach";
import { MediaPreview } from "./MediaPreview";
import { EnhancedMarkdownRenderer } from "../markdown/EnhancedMarkdownRenderer";
import { SpotLocationLine } from "../spotmap/SpotLocationLine";
import { parseSpotBody } from "~/lib/spotmap/parseSpotBody";
// Lazy import breaks the require cycle:
// PostCard → FullConversationDrawer → PostCard
const FullConversationDrawer = React.lazy(() =>
  import("./FullConversationDrawer").then((m) => ({
    default: m.FullConversationDrawer,
  })),
);
import { useToast } from "~/lib/toast-provider";
import { theme } from "~/lib/theme";
import { t } from "~/lib/i18n";
import type { Media, NestedDiscussion } from "../../lib/types";
import type { Discussion } from "@hiveio/dhive";
import { extractMediaFromBody, removeVideoLinksFromBody, metadataImageUrl, postPayout } from "~/lib/utils";
import { recordVote, resolveVoteState, useVoteOverrides } from "~/lib/vote-store";

// Action-bar icons (upvote / comment) — sized to match the web footer.
const ACTION_ICON_SIZE = 18;

// `value` is what the report API receives and must stay as is; only the label is translated.
const REPORT_REASONS = [
  { value: "Spam", labelKey: "feed.post.report_reason.spam" },
  { value: "Harassment or Abuse", labelKey: "feed.post.report_reason.harassment" },
  { value: "Inappropriate Content", labelKey: "feed.post.report_reason.inappropriate" },
  { value: "Copyright Violation", labelKey: "feed.post.report_reason.copyright" },
  { value: "Misinformation", labelKey: "feed.post.report_reason.misinformation" },
  { value: "Other", labelKey: "feed.post.report_reason.something_else" },
] as const;

// Helper function to format time in abbreviated format (2 characters max)
const formatTimeAbbreviated = (date: Date): string => {
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return t("feed.time.under_minute"); // Less than a minute, show 1m

  const diffInMinutes = Math.floor(diffInSeconds / 60);
  if (diffInMinutes < 60) return t("feed.time.minutes", { n: diffInMinutes });

  const diffInHours = Math.floor(diffInMinutes / 60);
  if (diffInHours < 24) return t("feed.time.hours", { n: diffInHours });

  const diffInDays = Math.floor(diffInHours / 24);
  if (diffInDays < 30) return t("feed.time.days", { n: diffInDays });

  const diffInMonths = Math.floor(diffInDays / 30);
  if (diffInMonths < 12) return t("feed.time.months", { count: diffInMonths });

  const diffInYears = Math.floor(diffInMonths / 12);
  return t("feed.time.years", { count: diffInYears });
};

interface PostCardProps {
  post: Discussion | NestedDiscussion;
  currentUsername: string | null;
  onOpenFullConversation?: (post: Discussion | NestedDiscussion) => void;
}

export const PostCard = React.memo(
  ({ post, currentUsername, onOpenFullConversation }: PostCardProps) => {
    // Mask the shared @skateuser account with the real (email/lite) author.
    const softOverlay = useSoftPostOverlay(post.author, post.permlink);
    const displayAuthor = softOverlay?.handle || post.author;
    const displayAvatar = softOverlay?.avatar_url || `${HIVE_AVATAR_URL}/${displayAuthor}/avatar/small`;
    const { session, followingList, updateUserRelationship } = useAuth();
    const { estimateVoteValue, isLoading: isVoteValueLoading } =
      useVoteValue(currentUsername);
    const { registerItem, unregisterItem } =
      useViewportTracker();
    const [isModalVisible, setIsModalVisible] = useState(false);
    const [selectedMedia, setSelectedMedia] = useState<Media | null>(null);
    const [isVoting, setIsVoting] = useState(false);
    const voteLockRef = useRef(false);
    const [showSlider, setShowSlider] = useState(false);
    const [voteWeight, setVoteWeight] = useState(100);
    const [isLiked, setIsLiked] = useState(false);
    // Only use local drawer state when parent doesn't provide a callback
    const [isFullConversationVisible, setIsFullConversationVisible] =
      useState(false);
    const [showUserMenu, setShowUserMenu] = useState(false);
    const [showReportModal, setShowReportModal] = useState(false);
    const [selectedReportReason, setSelectedReportReason] = useState("");
    const [reportAdditionalInfo, setReportAdditionalInfo] = useState("");
    const [isSubmittingReport, setIsSubmittingReport] = useState(false);

    // Register/unregister with viewport tracker
    useEffect(() => {
      registerItem(post.permlink);
      return () => unregisterItem(post.permlink);
    }, [post.permlink, registerItem, unregisterItem]);

    // Check if this post is currently visible
    const isVisible = useIsItemVisible(post.permlink);

    // Only computed once on mount (useState ignores the initializer on subsequent renders)
    // Same rule as the sync below: bridge votes carry rshares but no weight.
    const [voteCount, setVoteCount] = useState(
      () => resolveVoteState({}, post, currentUsername).voteCount,
    );

    const voteOverrides = useVoteOverrides();

    // Sync with the fetched data when it changes (e.g. a refresh), corrected by
    // any vote cast in this session. Without that correction a refetch inside
    // the API's 60s cache window empties the heart on the very screen the vote
    // was cast from (#48).
    useEffect(() => {
      if (!Array.isArray(post.active_votes)) return;
      const { isLiked: liked, voteCount: count } = resolveVoteState(
        voteOverrides,
        post,
        currentUsername,
      );
      setVoteCount(count);
      setIsLiked(liked);
    }, [post.active_votes, currentUsername, voteOverrides]);

    // Track the post's payout value for dynamic updates
    const [payoutValue, setPayoutValue] = useState(() => postPayout(post));
    const { showToast } = useToast();

    // Memoize media extraction
    const media = useMemo(() => extractMediaFromBody(post.body), [post.body]);

    // Spot posts get a rich, tappable location header instead of the raw
    // "Spot Name:" / "🌐 lat, lng (address)" text lines.
    const spot = useMemo(() => parseSpotBody(post.body), [post.body]);

    // Extract thumbnail for video posts from json_metadata
    const videoThumbnailUrl = useMemo(() => {
      if (!media.some((m) => m.type === "video")) return null;
      try {
        const raw =
          (post as any).post_json_metadata || (post as any).json_metadata;
        const metadata = typeof raw === "string" ? JSON.parse(raw) : raw;
        const metaImage = metadataImageUrl(metadata);
        if (metaImage) return metaImage;
      } catch {}
      // Fallback: first image in the body
      const firstImage = media.find((m) => m.type === "image");
      return firstImage?.url || null;
    }, [post, media]);

    // Memoize post content processing - remove iframes, images, and video links
    const postContent = useMemo(() => {
      // For spot posts, drop the parsed header lines (name + coords) — they're
      // rendered by SpotLocationLine — and keep only the description + media.
      let content = spot ? spot.rest : post.body;
      // Remove iframes (multiline) and images
      content = content.replace(
        /<iframe[\s\S]*?<\/iframe>|!\[.*?\]\(.*?\)/gi,
        "",
      );
      // Remove plain video URLs (YouTube and Odysee)
      content = removeVideoLinksFromBody(content);
      return content.trim();
    }, [post.body, spot]);

    // Memoize formatted date
    const formattedDate = useMemo(() => {
      const dateStr = post.created;
      if (!dateStr) return "";
      const date = new Date(dateStr.endsWith("Z") ? dateStr : dateStr + "Z");
      if (isNaN(date.getTime())) return "";
      return formatTimeAbbreviated(date);
    }, [post.created]);

    const handleMediaPress = useCallback((media: Media) => {
      setSelectedMedia(media);
      setIsModalVisible(true);
    }, []);

    const handleVote = async (customWeight?: number) => {
      // Synchronous, unlike setIsVoting: React hasn't committed the disabled
      // button yet when a second confirm arrives, and both would sail past
      // isLiked === false and cast. The other two vote handlers lock the same
      // way.
      if (voteLockRef.current || isLiked) return;
      voteLockRef.current = true;
      try {
        setIsVoting(true);

        if (!session || !session.username || !canPost(session)) {
          showToast(t("common.please_login_first"), "error");
          return;
        }

        if (session.username === "SPECTATOR") {
          showToast(t("common.please_login_first"), "error");
          return;
        }

        // Trigger haptic feedback before the vote
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

        // Calculate vote value before submitting
        const votePercentage = customWeight ?? voteWeight;
        let estimatedValue = 0;

        try {
          if (!isVoteValueLoading) {
            estimatedValue = await estimateVoteValue(votePercentage);
          }
        } catch (err) {
          // Continue with vote even if estimation fails
        }

        // Optimistically update the UI
        const previousLikedState = isLiked;
        const previousVoteCount = voteCount;
        const previousPayoutValue = payoutValue;
        const weight = Math.round(votePercentage * 100);

        setIsLiked(true);
        setVoteCount((prevCount) => prevCount + 1);

        if (estimatedValue > 0) {
          setPayoutValue((prev) => prev + estimatedValue);
        }

        try {
          // Routes to the server for email (userbase) accounts, signs locally
          // for classic Hive-key accounts.
          await castVote(session, post.author, post.permlink, weight);

          // Tell the rest of the app, which reads other snapshots of this post.
          recordVote(post.author, post.permlink, weight);

          // Show simple success toast
          showToast(t("feed.post.vote_submitted"), "success");
        } catch (err) {
          // Revert the optimistic updates if the request failed
          setIsLiked(previousLikedState);
          setVoteCount(previousVoteCount);
          setPayoutValue(previousPayoutValue);
          throw err;
        }
      } catch (error) {
        let errorMessage = t("common.error.vote_failed");
        if (error instanceof Error) {
          errorMessage = error.message;
        }
        showToast(errorMessage, "error");
      } finally {
        voteLockRef.current = false;
        setIsVoting(false);
        setShowSlider(false);
      }
    };

    const calculateTotalValue = () => {
      return payoutValue.toFixed(2);
    };

    // The whole action row (icons, counters and payout) shifts to the accent
    // colour once the viewer has voted — the row reads as one unit.
    const rowColor = isLiked ? theme.colors.primary : theme.colors.text;

    const handleProfilePress = () => {
      router.push({
        pathname: "/(tabs)/profile",
        params: { username: post.author },
      });
    };

    const handleConversationPress = () => {
      if (onOpenFullConversation) {
        onOpenFullConversation(post);
      } else {
        setIsFullConversationVisible(true);
      }
    };

    const handleBodyPress = () => {
      if (onOpenFullConversation) {
        onOpenFullConversation(post);
      } else {
        setIsFullConversationVisible(true);
      }
    };

    const handleUserMenuPress = () => {
      setShowUserMenu(true);
    };

    const handleUserAction = async (action: "follow" | "unfollow" | "mute") => {
      if (!session || session.username === "SPECTATOR") {
        showToast(t("common.please_login_first"), "error");
        return;
      }

      try {
        let relationship: "blog" | "ignore" | "" = "";
        let successMessage = "";

        switch (action) {
          case "follow":
            relationship = "blog";
            successMessage = t("feed.post.following_toast", { author: post.author });
            break;
          case "unfollow":
            relationship = "";
            successMessage = t("feed.post.unfollowed_toast", { author: post.author });
            break;
          case "mute":
            relationship = "ignore";
            successMessage = t("feed.post.muted_toast", { author: post.author });
            break;
        }

        await updateUserRelationship(post.author, relationship);
        showToast(successMessage, "success");
      } catch (error) {
        showToast(
          error instanceof Error ? error.message : t("feed.post.relationship_failed"),
          "error",
        );
      } finally {
        setShowUserMenu(false);
      }
    };

    const handleReportPost = () => {
      setShowReportModal(true);
      setShowUserMenu(false);
    };

    const handleSubmitReport = async () => {
      if (!selectedReportReason) {
        showToast(t("feed.post.report_reason_required"), "error");
        return;
      }

      if (!session || !canPost(session)) {
        showToast(t("common.please_login_first"), "error");
        return;
      }

      try {
        setIsSubmittingReport(true);

        // Routes to the server for email (userbase) accounts, signs locally for
        // classic key accounts. Throws on failure.
        await submitReport(session, {
          reportedAuthor: post.author,
          reportedPermlink: post.permlink,
          reason: selectedReportReason,
          additionalInfo: reportAdditionalInfo,
        });

        showToast(t("feed.post.report_submitted"), "success");
        setShowReportModal(false);
        setSelectedReportReason("");
        setReportAdditionalInfo("");
      } catch (error) {
        let errorMessage = t("feed.post.report_failed");
        if (error instanceof Error) {
          errorMessage = error.message;
        }
        showToast(errorMessage, "error");
      } finally {
        setIsSubmittingReport(false);
      }
    };

    // Create dynamic styles based on theme with Fira Code font

    return (
      <>
        <View style={styles.container}>
          {/* Header: avatar sits on the name row, so the card is one block with
              a single left edge instead of a portrait column beside it (#71) */}
          <View style={styles.headerContainer}>
            <Pressable onPress={handleProfilePress}>
              <Image
                source={{
                  uri: displayAvatar,
                }}
                style={styles.profileImage}
                transition={200}
                recyclingKey={displayAuthor}
              />
            </Pressable>

            <Pressable onPress={handleProfilePress} style={styles.authorPressable}>
              <Text style={styles.authorText} numberOfLines={1}>
                {displayAuthor}
              </Text>
            </Pressable>
            <Text style={styles.dateText}>{formattedDate}</Text>

            {/* Three dots menu - only show if not viewing own post */}
            {currentUsername && post.author !== currentUsername && (
              <Pressable onPress={handleUserMenuPress} style={styles.menuButton}>
                <FontAwesome
                  name="ellipsis-h"
                  size={16}
                  color={theme.colors.text}
                />
              </Pressable>
            )}
          </View>

          {/* Spot location — rich, tappable Google Maps link */}
          {spot && (
            <SpotLocationLine
              name={spot.name}
              lat={spot.lat}
              lng={spot.lng}
              address={spot.address}
            />
          )}

          {/* Content */}
          <Pressable onPress={handleBodyPress}>
            {postContent !== "" && (
              <View style={styles.contentContainer}>
                <EnhancedMarkdownRenderer content={postContent} />
              </View>
            )}
          </Pressable>

          {/* Media - outside Pressable so clicks don't open conversation */}
          {media.length > 0 && (
            <View style={styles.mediaContainer}>
              <MediaPreview
                media={media}
                onMediaPress={handleMediaPress}
                selectedMedia={selectedMedia}
                isModalVisible={isModalVisible}
                onCloseModal={() => setIsModalVisible(false)}
                isVisible={isVisible}
                thumbnailUrl={videoThumbnailUrl}
              />
            </View>
          )}

          {/* Action bar: full-width row for thumb reach, contents inset to the
              content column so the card reads as one block (#71) */}
          <View style={styles.bottomBar}>
            {showSlider ? (
              /* Voting slider mode - takes entire bottom bar */
              <View style={styles.votingSliderContainer}>
                {/* Confirm and cancel live inside the slider now: the button
                    reads "VOTE 100%", so it needs the value anyway. */}
                <VotingSlider
                  value={voteWeight}
                  onValueChange={setVoteWeight}
                  onConfirm={() => handleVote(voteWeight)}
                  onCancel={() => setShowSlider(false)}
                  isVoting={isVoting}
                  minimumValue={1}
                  maximumValue={100}
                />
                {/* Nothing on this bar says a vote is worth money, and it is
                    the one thing a newcomer can't guess (#68). */}
                <CoachTip
                  step="vote"
                  text={t("feed.post.vote_coach_tip")}
                />
              </View>
            ) : (
              /* Normal bottom bar mode */
              <>
                <View style={styles.actionsContainer}>
                  {/* Voting section */}
                  <Pressable
                    onPress={() => setShowSlider(true)}
                    style={({ pressed }) => [
                      styles.actionItem,
                      styles.voteItem,
                      { opacity: isVoting ? 0.5 : pressed ? 0.7 : 0.9 },
                    ]}
                    // Inert once you've voted. Tapping again used to reopen the
                    // slider and cast weight 0, which reads as "vote again" and
                    // silently took the vote back instead.
                    disabled={isVoting || isLiked}
                    hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    accessibilityRole="button"
                    // The count is hidden at 0, so the label carries it — an
                    // icon-only control would otherwise announce nothing.
                    accessibilityLabel={
                      isLiked
                        ? t("feed.post.a11y.voted", { count: voteCount })
                        : t("feed.post.a11y.upvote", { count: voteCount })
                    }
                    accessibilityState={{
                      selected: isLiked,
                      disabled: isVoting || isLiked,
                    }}
                    accessibilityHint={
                      isLiked ? undefined : t("feed.post.a11y.vote_hint")
                    }
                  >
                    <View style={styles.iconBox}>
                      {isLiked ? (
                        <Check size={ACTION_ICON_SIZE} color={rowColor} />
                      ) : (
                        <ArrowUp size={ACTION_ICON_SIZE} color={rowColor} />
                      )}
                    </View>
                    {voteCount > 0 && (
                      <Text style={[styles.actionText, { color: rowColor }]}>
                        {voteCount}
                      </Text>
                    )}
                  </Pressable>

                  {/* Purely decorative — never announce a stray "|" between
                      the two controls. */}
                  <Text
                    style={styles.actionSeparator}
                    selectable={false}
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                  >
                    |
                  </Text>

                  {/* Replies section - clickable to open conversation */}
                  <Pressable
                    onPress={handleConversationPress}
                    style={({ pressed }) => [
                      styles.actionItem,
                      styles.commentItem,
                      { opacity: pressed ? 0.7 : 0.9 },
                    ]}
                    hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    accessibilityRole="button"
                    accessibilityLabel={t("feed.post.a11y.replies", { count: post.children })}
                    accessibilityHint={t("feed.post.a11y.replies_hint")}
                  >
                    <View style={styles.iconBox}>
                      <FontAwesome
                        name="comment-o"
                        size={ACTION_ICON_SIZE}
                        color={rowColor}
                      />
                    </View>
                    <Text style={[styles.actionText, { color: rowColor }]}>
                      {post.children}
                    </Text>
                  </Pressable>
                </View>

                {/* "$" and the amount are separate Texts for spacing, so group
                    them for screen readers instead of announcing two fragments. */}
                <View
                  style={styles.payoutContainer}
                  accessible
                  accessibilityLabel={t("feed.post.a11y.payout", { amount: calculateTotalValue() })}
                >
                  <Text style={[styles.payoutText, { color: rowColor }]}>$</Text>
                  <Text style={[styles.payoutText, { color: rowColor }]}>
                    {calculateTotalValue()}
                  </Text>
                </View>
              </>
            )}
          </View>
        </View>

        {/* Conversation drawer — only mounted when parent doesn't provide a callback (fallback mode) */}
        {!onOpenFullConversation && isFullConversationVisible && (
          <React.Suspense fallback={null}>
            <FullConversationDrawer
              visible={isFullConversationVisible}
              onClose={() => setIsFullConversationVisible(false)}
              author={post.author}
              permlink={post.permlink}
            />
          </React.Suspense>
        )}

        {/* User Menu Modal */}
        <Modal
          visible={showUserMenu}
          transparent
          animationType="fade"
          onRequestClose={() => setShowUserMenu(false)}
        >
          <Pressable
            style={styles.modalOverlay}
            onPress={() => setShowUserMenu(false)}
          >
            <View style={styles.userMenuContainer}>
              <Text style={styles.userMenuTitle}>@{post.author}</Text>

              {followingList.includes(post.author) ? (
                <Pressable
                  style={styles.userMenuButton}
                  onPress={() => handleUserAction("unfollow")}
                >
                  <Text style={styles.userMenuButtonText}>{t("feed.post.menu.unfollow")}</Text>
                </Pressable>
              ) : (
                <Pressable
                  style={styles.userMenuButton}
                  onPress={() => handleUserAction("follow")}
                >
                  <Text style={styles.userMenuButtonText}>{t("feed.post.menu.follow")}</Text>
                </Pressable>
              )}

              <Pressable
                style={styles.userMenuButton}
                onPress={() => handleUserAction("mute")}
              >
                <Text style={styles.userMenuButtonText}>{t("feed.post.menu.mute_block")}</Text>
              </Pressable>

              <Pressable
                style={styles.userMenuButton}
                onPress={() => handleReportPost()}
              >
                <Text style={styles.userMenuButtonText}>{t("feed.post.report_post")}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Modal>

        {/* Report Modal */}
        <Modal
          visible={showReportModal}
          transparent
          animationType="slide"
          onRequestClose={() => setShowReportModal(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.reportModalContainer}>
              <ScrollView style={styles.reportModalContent}>
                <Text style={styles.reportModalTitle}>{t("feed.post.report_post")}</Text>
                <Text style={styles.reportModalSubtitle}>@{post.author}</Text>

                <Text style={styles.reportSectionTitle}>
                  {t("feed.post.report_reason_label")}
                </Text>

                {REPORT_REASONS.map(({ value, labelKey }) => (
                  <Pressable
                    key={value}
                    style={[
                      styles.reportReasonButton,
                      selectedReportReason === value &&
                        styles.reportReasonButtonSelected,
                    ]}
                    onPress={() => setSelectedReportReason(value)}
                  >
                    <Text
                      style={[
                        styles.reportReasonText,
                        selectedReportReason === value &&
                          styles.reportReasonTextSelected,
                      ]}
                    >
                      {t(labelKey)}
                    </Text>
                  </Pressable>
                ))}

                <Text style={styles.reportSectionTitle}>
                  {t("feed.post.report_info_label")}
                </Text>
                <TextInput
                  style={styles.reportTextInput}
                  multiline
                  numberOfLines={4}
                  placeholder={t("feed.post.report_info_placeholder")}
                  placeholderTextColor={theme.colors.gray}
                  value={reportAdditionalInfo}
                  onChangeText={setReportAdditionalInfo}
                  editable={!isSubmittingReport}
                />

                <View style={styles.reportModalButtons}>
                  <Pressable
                    style={[
                      styles.reportModalButton,
                      styles.reportCancelButton,
                    ]}
                    onPress={() => setShowReportModal(false)}
                    disabled={isSubmittingReport}
                  >
                    <Text style={styles.reportCancelButtonText}>{t("common.cancel")}</Text>
                  </Pressable>

                  <Pressable
                    style={[
                      styles.reportModalButton,
                      styles.reportSubmitButton,
                      (!selectedReportReason || isSubmittingReport) &&
                        styles.reportSubmitButtonDisabled,
                    ]}
                    onPress={handleSubmitReport}
                    disabled={!selectedReportReason || isSubmittingReport}
                  >
                    {isSubmittingReport ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={styles.reportSubmitButtonText}>
                        {t("feed.post.report_submit")}
                      </Text>
                    )}
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>
      </>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    width: "100%",
    marginBottom: 0,
    backgroundColor: theme.colors.card,
    // Header, media and action bar all line up against this one inset (#71).
    // Note it is the card's own, on top of whatever the screen already adds:
    // the feed, profile and conversation each pad 16 too, the conversation
    // drawer pads nothing, so the card is not equally inset everywhere.
    paddingHorizontal: theme.spacing.md,
  },
  profileImage: {
    width: 40,
    height: 40,
    borderRadius: theme.borderRadius.full,
  },
  headerContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.sm,
    // On the header, not on the body: a post with no text has no body to carry
    // the gap, and its media would sit flush against the name row.
    marginBottom: theme.spacing.sm,
  },
  // The name shares its row with the avatar now. Without this a long handle
  // pushes the date and the menu off a narrow screen. It belongs on the
  // Pressable, not on the Text: only the direct child of the row shrinks, and a
  // View defaults to flexShrink 0, so the text would never get a narrow enough
  // box for numberOfLines to truncate against.
  authorPressable: {
    flexShrink: 1,
  },
  authorText: {
    fontSize: theme.fontSizes.md, // Force consistent font size
    fontWeight: "bold",
    color: theme.colors.text,
    fontFamily: theme.fonts.bold,
  },
  dateText: {
    fontSize: theme.fontSizes.xs, // Force consistent font size
    color: theme.colors.muted,
  },
  contentContainer: {
    marginBottom: theme.spacing.sm,
  },
  contentText: {
    fontSize: theme.fontSizes.md, // Force consistent font size
    color: theme.colors.text,
    lineHeight: 20,
    fontFamily: theme.fonts.default,
  },
  linkText: {
    fontSize: theme.fontSizes.md, // Force consistent font size
    color: theme.colors.green,
    textDecorationLine: "underline",
  },
  mentionText: {
    fontSize: theme.fontSizes.md, // Force consistent font size
    color: theme.colors.green,
    fontWeight: "bold",
    fontFamily: theme.fonts.bold,
  },
  mediaContainer: {
    marginBottom: 0,
  },
  bottomBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    // Horizontal inset comes from the card container now.
    paddingVertical: theme.spacing.sm,
  },
  payoutContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.xxs,
  },
  payoutText: {
    fontSize: theme.fontSizes.sm,
    fontFamily: theme.fonts.regular,
  },
  actionsContainer: {
    flexDirection: "row",
    alignItems: "center",
    // Cancels actionItem's own padding so the vote icon starts on the card's
    // left edge, not 8pt inside it. The tap target keeps the padding.
    marginLeft: -theme.spacing.sm,
  },
  actionItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.xs,
  },
  voteItem: {
    gap: theme.spacing.xs,
  },
  commentItem: {
    gap: 6,
  },
  // Fixed box so the counter doesn't shift when the icon swaps (↑ ↔ ✓).
  iconBox: {
    width: ACTION_ICON_SIZE,
    height: ACTION_ICON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  actionSeparator: {
    fontSize: theme.fontSizes.sm,
    fontFamily: theme.fonts.regular,
    color: theme.colors.gray,
  },
  actionText: {
    fontSize: theme.fontSizes.sm,
    fontFamily: theme.fonts.regular,
  },
  voteButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.xxs,
    paddingHorizontal: theme.spacing.xs,
    paddingVertical: theme.spacing.xxs,
    borderRadius: theme.borderRadius.xs,
  },
  disabledButton: {
    opacity: 0.7,
  },
  // New styles for full-width voting slider
  votingSliderContainer: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    height: 44,
    marginBottom: theme.spacing.xxs,
  },
  menuButton: {
    padding: theme.spacing.sm,
    marginLeft: "auto",
    minWidth: 40,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  userMenuContainer: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing.md,
    marginHorizontal: theme.spacing.lg,
    minWidth: 200,
  },
  userMenuTitle: {
    fontSize: theme.fontSizes.lg,
    fontWeight: "bold",
    color: theme.colors.text,
    marginBottom: theme.spacing.md,
    textAlign: "center",
    fontFamily: theme.fonts.bold,
  },
  userMenuButton: {
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    marginVertical: theme.spacing.xs,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: "rgba(50, 205, 50, 0.1)",
  },
  userMenuButtonText: {
    fontSize: theme.fontSizes.md,
    color: theme.colors.text,
    textAlign: "center",
    fontFamily: theme.fonts.regular,
  },
  // Report Modal Styles
  reportModalContainer: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.borderRadius.lg,
    margin: theme.spacing.md,
    maxHeight: "80%",
    width: "90%",
    alignSelf: "center",
  },
  reportModalContent: {
    padding: theme.spacing.lg,
  },
  reportModalTitle: {
    fontSize: theme.fontSizes.xl,
    fontWeight: "bold",
    color: theme.colors.text,
    textAlign: "center",
    marginBottom: theme.spacing.xs,
    fontFamily: theme.fonts.bold,
  },
  reportModalSubtitle: {
    fontSize: theme.fontSizes.md,
    color: theme.colors.gray,
    textAlign: "center",
    marginBottom: theme.spacing.lg,
    fontFamily: theme.fonts.regular,
  },
  reportSectionTitle: {
    fontSize: theme.fontSizes.md,
    fontWeight: "bold",
    color: theme.colors.text,
    marginBottom: theme.spacing.sm,
    fontFamily: theme.fonts.bold,
  },
  reportReasonButton: {
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    marginVertical: theme.spacing.xs,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.gray,
    backgroundColor: "transparent",
  },
  reportReasonButtonSelected: {
    backgroundColor: "rgba(50, 205, 50, 0.2)",
    borderColor: theme.colors.green,
  },
  reportReasonText: {
    fontSize: theme.fontSizes.md,
    color: theme.colors.text,
    textAlign: "center",
    fontFamily: theme.fonts.regular,
  },
  reportReasonTextSelected: {
    color: theme.colors.green,
    fontWeight: "bold",
    fontFamily: theme.fonts.bold,
  },
  reportTextInput: {
    borderWidth: 1,
    borderColor: theme.colors.gray,
    borderRadius: theme.borderRadius.sm,
    padding: theme.spacing.sm,
    fontSize: theme.fontSizes.md,
    color: theme.colors.text,
    backgroundColor: "rgba(255, 255, 255, 0.05)",
    textAlignVertical: "top",
    marginBottom: theme.spacing.lg,
    fontFamily: theme.fonts.regular,
  },
  reportModalButtons: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: theme.spacing.md,
  },
  reportModalButton: {
    flex: 1,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  reportCancelButton: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: theme.colors.gray,
  },
  reportCancelButtonText: {
    fontSize: theme.fontSizes.md,
    color: theme.colors.gray,
    fontFamily: theme.fonts.regular,
  },
  reportSubmitButton: {
    backgroundColor: theme.colors.green,
  },
  reportSubmitButtonDisabled: {
    backgroundColor: theme.colors.gray,
    opacity: 0.5,
  },
  reportSubmitButtonText: {
    fontSize: theme.fontSizes.md,
    color: "#000",
    fontWeight: "bold",
    fontFamily: theme.fonts.bold,
  },
});
