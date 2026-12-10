import { ThreadGate } from "./PrivatePost";
import React, { useRef, useEffect, useState } from "react";
import {
  View,
  Modal,
  ScrollView,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Animated,
  Dimensions,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Text } from "~/components/ui/text";
import { PostCard } from "./PostCard";
import { ReplyComposer } from "~/components/ui/ReplyComposer";
import { useReplies } from "~/lib/hooks/useReplies";
import { useAuth } from "~/lib/auth-provider";
import { theme } from "~/lib/theme";
import { t } from "~/lib/i18n";
import type { Discussion } from "@hiveio/dhive";
import type { NestedDiscussion } from "~/lib/types";

const { height: SCREEN_HEIGHT } = Dimensions.get("window");
const PARTIAL_HEIGHT = SCREEN_HEIGHT * 0.8;

interface FullConversationDrawerProps {
  visible: boolean;
  onClose: () => void;
  author: string;
  permlink: string;
  discussion?: Discussion; // optional — if provided, renders the original post card at the top
  partial?: boolean; // when true, drawer occupies 80% height anchored to the bottom
}

// One Modal per open, with no native animation: the private-post check renders
// inside it. Before, a full-screen "slide" Modal was swapped for this one when
// the check returned. iOS ignores a dismiss that arrives during a presentation
// animation, so the swap could leave an invisible view controller over the tab
// screen that swallowed every touch on the feed (the tab bar stayed alive).
export function FullConversationDrawer({
  visible,
  onClose,
  author,
  permlink,
  discussion,
  partial,
}: FullConversationDrawerProps) {
  const translateY = useRef(new Animated.Value(SCREEN_HEIGHT)).current;
  const backdropOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.parallel([
      Animated.timing(translateY, {
        toValue: visible ? 0 : SCREEN_HEIGHT,
        duration: 300,
        useNativeDriver: true,
      }),
      Animated.timing(backdropOpacity, {
        toValue: visible ? 1 : 0,
        duration: 300,
        useNativeDriver: true,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [visible]);

  const handleClose = () => {
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: SCREEN_HEIGHT,
        duration: 300,
        useNativeDriver: true,
      }),
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }),
    ]).start(() => {
      onClose();
    });
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={handleClose}
    >
      <View style={styles.modalContainer}>
        {/* Backdrop */}
        <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]}>
          <Pressable style={styles.backdropPress} onPress={handleClose} />
        </Animated.View>

        {/* Drawer */}
        <Animated.View
          style={[
            styles.drawer,
            partial && styles.drawerPartial,
            {
              transform: [{ translateY }],
            },
          ]}
        >
          <ThreadGate
            key={JSON.stringify([author, permlink])}
            author={author}
            permlink={permlink}
            fallback={(content) => (
              <>
                <DrawerHeader onBack={handleClose} />
                <View style={styles.gate}>{content}</View>
              </>
            )}
          >
            <DrawerBody
              author={author}
              permlink={permlink}
              discussion={discussion}
              partial={partial}
              onBack={handleClose}
            />
          </ThreadGate>
        </Animated.View>
      </View>
    </Modal>
  );
}

/** Back arrow + title, with safe area padding. Shared by the thread and the private-check states. */
function DrawerHeader({ onBack }: { onBack: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.headerContainer, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={onBack} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.headerTitle}>{t("feed.conversation.title")}</Text>
        <View style={styles.headerSpacer} />
      </View>
    </View>
  );
}

function DrawerBody({
  author,
  permlink,
  discussion,
  partial,
  onBack,
}: Pick<FullConversationDrawerProps, "author" | "permlink" | "discussion" | "partial"> & {
  onBack: () => void;
}) {
  const { username } = useAuth();
  const insets = useSafeAreaInsets();
  const { comments, isLoading, error } = useReplies(author, permlink, true);
  // Replies posted from this drawer, shown until the next fetch includes them
  // (the drawer refetches each time it opens). Same approach as app/conversation.tsx.
  const [posted, setPosted] = useState<NestedDiscussion[]>([]);
  const replies = [...comments, ...posted];

  // Recursive function to render all nested replies as PostCards with only 1 level of indentation
  const renderNestedReplies = (
    replies: NestedDiscussion[],
    depth: number = 0,
  ): React.ReactElement[] => {
    return replies.map((reply, index) => (
      <View key={`${reply.author}/${reply.permlink}-${depth}-${index}`}>
        {/* Add indentation only for depth > 0 (replies to replies) */}
        <View style={depth > 0 ? styles.indentedReply : undefined}>
          {/* Each reply is a full PostCard. PostCard now accepts NestedDiscussion as well as Discussion. */}
          <PostCard post={reply} currentUsername={username} />
        </View>
        {/* Recursively render nested replies - they'll all get the same indentation */}
        {reply.replies && reply.replies.length > 0 && (
          <View>{renderNestedReplies(reply.replies, depth + 1)}</View>
        )}

        {/* Separator between same-level replies */}
        {index < replies.length - 1 && <View style={styles.separator} />}
      </View>
    ));
  };

  return (
    <KeyboardAvoidingView
      style={styles.keyboardAvoidingView}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      // KeyboardAvoidingView measures itself relative to the drawer, not
      // the screen, so the partial drawer's distance from the top has to be
      // passed in, or the composer stays under the keyboard. iOS only: Android
      // was not reported and resizes the window itself.
      keyboardVerticalOffset={
        partial ? (Platform.OS === "ios" ? SCREEN_HEIGHT - PARTIAL_HEIGHT : 0) : insets.top
      }
    >
      <DrawerHeader onBack={onBack} />

      {/* Content */}
      <ScrollView
        style={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Original Post */}
        {discussion && (
          <View style={styles.mainPost}>
            <PostCard post={discussion} currentUsername={username} />
          </View>
        )}

        <View style={styles.divider} />

        {/* All Replies (Recursive) */}
        {isLoading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.colors.green} />
            <Text style={styles.loadingText}>
              {t("feed.drawer.loading")}
            </Text>
          </View>
        ) : error ? (
          <View style={styles.errorContainer}>
            <Text style={styles.errorText}>
              {t("feed.drawer.error")}
            </Text>
          </View>
        ) : replies.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyText}>{t("feed.drawer.empty")}</Text>
          </View>
        ) : (
          <View style={styles.repliesContainer}>
            {renderNestedReplies(replies)}
          </View>
        )}
      </ScrollView>

      {/* Reply Box at Bottom */}
      {username && username !== "SPECTATOR" && (
        <View
          style={[
            styles.replySection,
            { paddingBottom: insets.bottom || theme.spacing.md },
          ]}
        >
          <ReplyComposer
            parentAuthor={author}
            parentPermlink={permlink}
            onReplySuccess={(reply) =>
              setPosted((prev) => [...prev, { ...reply, replies: [] }])
            }
            placeholder={t("feed.drawer.reply_placeholder")}
            buttonLabel={t("feed.drawer.reply_button")}
          />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  modalContainer: {
    flex: 1,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
  backdropPress: {
    flex: 1,
  },
  drawer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    height: SCREEN_HEIGHT,
    backgroundColor: theme.colors.background,
  },
  drawerPartial: {
    top: undefined,
    height: PARTIAL_HEIGHT,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: "hidden",
  },
  keyboardAvoidingView: {
    flex: 1,
  },
  gate: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  headerContainer: {
    backgroundColor: theme.colors.background,
  },
  handle: {
    width: 40,
    height: 4,
    backgroundColor: theme.colors.border,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: theme.spacing.sm,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: theme.spacing.md,
    paddingBottom: theme.spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  backButton: {
    padding: theme.spacing.xs,
    width: 40,
  },
  headerTitle: {
    fontSize: theme.fontSizes.lg,
    fontWeight: "bold",
    color: theme.colors.text,
    fontFamily: theme.fonts.bold,
    flex: 1,
    textAlign: "center",
  },
  headerSpacer: {
    width: 40,
  },
  content: {
    flex: 1,
  },
  mainPost: {
    backgroundColor: theme.colors.card,
  },
  divider: {
    height: 8,
    backgroundColor: theme.colors.background,
  },
  repliesContainer: {
    backgroundColor: theme.colors.card,
  },
  nestedContainer: {
    backgroundColor: theme.colors.card,
  },
  separator: {
    height: 1,
    backgroundColor: theme.colors.border,
    marginBottom: theme.spacing.sm,
  },
  loadingContainer: {
    alignItems: "center",
    padding: theme.spacing.xl,
  },
  loadingText: {
    marginTop: theme.spacing.sm,
    color: theme.colors.muted,
    fontSize: theme.fontSizes.sm,
  },
  errorContainer: {
    alignItems: "center",
    padding: theme.spacing.xl,
  },
  errorText: {
    color: theme.colors.danger,
    fontSize: theme.fontSizes.sm,
  },
  emptyContainer: {
    alignItems: "center",
    padding: theme.spacing.xl,
  },
  emptyText: {
    color: theme.colors.muted,
    fontSize: theme.fontSizes.sm,
    textAlign: "center",
  },
  safeArea: {
    flex: 1,
  },
  indentedReply: {
    marginLeft: theme.spacing.md,
  },
  replySection: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.card,
  },
});
