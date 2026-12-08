import { isPrivatePost } from "~/lib/private-post";
import { PrivatePostCard } from "./PrivatePost";
import React, { useState } from 'react';
import {
  View,
  Pressable,
  Image,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { FontAwesome } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Text } from '../ui/text';
import { HIVE_AVATAR_URL } from '~/lib/constants';
import { useSoftPostOverlay } from '~/lib/userbase/soft-post-context';
import { EnhancedMarkdownRenderer } from '../markdown/EnhancedMarkdownRenderer';
import { MediaPreview } from './MediaPreview';
import { ReplyComposer } from '../ui/ReplyComposer';
import { useAuth } from '~/lib/auth-provider';
import { useToast } from '~/lib/toast-provider';
import { castVote, canPost } from '~/lib/posting';
import { theme } from '~/lib/theme';
import { t } from '~/lib/i18n';
import { extractMediaFromBody } from '~/lib/utils';
import { recordVote, resolveVoteState, useVoteOverrides } from '~/lib/vote-store';
import type { Discussion } from '@hiveio/dhive';
import type { Media, NestedDiscussion } from '../../lib/types';

// Helper function to format time in abbreviated format
const formatTimeAbbreviated = (date: Date): string => {
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  
  if (diffInSeconds < 60) return t('feed.time.under_minute');
  
  const diffInMinutes = Math.floor(diffInSeconds / 60);
  if (diffInMinutes < 60) return t('feed.time.minutes', { n: diffInMinutes });
  
  const diffInHours = Math.floor(diffInMinutes / 60);
  if (diffInHours < 24) return t('feed.time.hours', { n: diffInHours });
  
  const diffInDays = Math.floor(diffInHours / 24);
  if (diffInDays < 30) return t('feed.time.days', { n: diffInDays });
  
  const diffInMonths = Math.floor(diffInDays / 30);
  if (diffInMonths < 12) return t('feed.time.months', { count: diffInMonths });
  
  const diffInYears = Math.floor(diffInMonths / 12);
  return t('feed.time.years', { count: diffInYears });
};

interface ConversationReplyProps {
  post: NestedDiscussion;
  currentUsername: string | null;
  depth?: number;
  maxDepth?: number;
  onReplySuccess?: (newReply: Discussion) => void;
}

export function ConversationReply(props: ConversationReplyProps) {
  return isPrivatePost(props.post) ? <PrivatePostCard post={props.post} /> : <PublicReply {...props} />;
}

function PublicReply({
  post, 
  currentUsername, 
  depth = 0,
  maxDepth = 3,
  onReplySuccess
}: ConversationReplyProps) {
  // Mask the shared @skateuser account with the real (email/lite) author.
  const softOverlay = useSoftPostOverlay(post.author, post.permlink);
  const displayAuthor = softOverlay?.handle || post.author;
  const displayAvatar = softOverlay?.avatar_url || `${HIVE_AVATAR_URL}/${post.author}/avatar/small`;
  const { session } = useAuth();
  const [isModalVisible, setIsModalVisible] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<Media | null>(null);
  const [isVoting, setIsVoting] = useState(false);
  // rshares, not weight: bridge votes carry no weight, and weight is 0 on many real upvotes.
  // The overrides hold votes cast this session, which the fetched thread may predate.
  const voteOverrides = useVoteOverrides();
  const [initialVote] = useState(() => resolveVoteState(voteOverrides, post, currentUsername));
  const [isLiked, setIsLiked] = useState(initialVote.isLiked);
  const [showReplyComposer, setShowReplyComposer] = useState(false);
  const [voteCount, setVoteCount] = useState(initialVote.voteCount);
  const { showToast } = useToast();

  const handleMediaPress = (media: Media) => {
    setSelectedMedia(media);
    setIsModalVisible(true);
  };

  const handleVote = async () => {
    // Like PostCard: a vote already cast isn't undone by a tap.
    if (isLiked) return;
    try {
      setIsVoting(true);

      if (!canPost(session)) {
        showToast(t('common.please_login_first'), 'error');
        return;
      }

      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

      const previousLikedState = isLiked;
      setIsLiked(!isLiked);
      setVoteCount(prevCount => previousLikedState ? prevCount - 1 : prevCount + 1);

      try {
        await castVote(
          session!,
          post.author,
          post.permlink,
          previousLikedState ? 0 : 10000 // Full vote weight
        );
        recordVote(post.author, post.permlink, previousLikedState ? 0 : 10000);
      } catch (err) {
        setIsLiked(previousLikedState);
        setVoteCount(prevCount => previousLikedState ? prevCount + 1 : prevCount - 1);
        throw err;
      }
    } catch (error) {
      let errorMessage = t('common.error.vote_failed');
      if (error instanceof Error) {
        errorMessage = error.message;
      }
      showToast(errorMessage, 'error');
    } finally {
      setIsVoting(false);
    }
  };

  const handleProfilePress = () => {
    router.push({
      pathname: "/(tabs)/profile",
      params: { username: post.author }
    });
  };

  const handleReplyPress = () => {
    setShowReplyComposer(!showReplyComposer);
  };

  const handleReplySuccess = (newReply: Discussion) => {
    setShowReplyComposer(false);
    if (onReplySuccess) {
      onReplySuccess(newReply);
    }
  };

  const media = extractMediaFromBody(post.body);
  const postContent = post.body.replace(/<iframe.*?<\/iframe>|!\[.*?\]\(.*?\)/g, '').trim();

  // Calculate dynamic styles based on depth
  const dynamicStyles = {
    container: {
      ...styles.container,
      backgroundColor: depth && depth > 0 ? theme.colors.background : theme.colors.card,
      marginLeft: (depth || 0) * 2, // Subtle indentation increase per depth
    },
    leftColumn: {
      ...styles.leftColumn,
      width: Math.max(20, 32 - (depth || 0) * 2), // Slightly smaller profile pics for deeper nesting
    },
    profileImage: {
      ...styles.profileImage,
      width: Math.max(16, 28 - (depth || 0) * 2),
      height: Math.max(16, 28 - (depth || 0) * 2),
    },
  };

  return (
    <View style={dynamicStyles.container}>
      <View style={styles.mainLayout}>
        {/* Left column: Profile pic */}
        <View style={dynamicStyles.leftColumn}>
          <Pressable onPress={handleProfilePress}>
            <Image
              source={{ uri: displayAvatar }}
              style={dynamicStyles.profileImage}
              alt={t('feed.reply.a11y.avatar_alt', { author: post.author })}
            />
          </Pressable>
        </View>
        
        {/* Right column: Content */}
        <View style={styles.rightColumn}>
          {/* Header */}
          <View style={styles.headerContainer}>
            <Pressable onPress={handleProfilePress}>
              <Text style={styles.authorText}>{displayAuthor}</Text>
            </Pressable>
            <Text style={styles.dateText}>
              {(() => {
                const dateStr = post.created;
                if (!dateStr) return '';
                const date = new Date(dateStr.endsWith('Z') ? dateStr : dateStr + 'Z');
                if (isNaN(date.getTime())) return '';
                return formatTimeAbbreviated(date);
              })()}
            </Text>
          </View>

          {/* Content */}
          <Pressable onPress={handleReplyPress} style={styles.pressableContent}>
            {postContent !== '' && (
              <View style={styles.contentContainer}>
                <EnhancedMarkdownRenderer content={postContent} />
              </View>
            )}

            {media.length > 0 && (
              <View style={styles.mediaContainer}>
                <MediaPreview
                  media={media}
                  onMediaPress={handleMediaPress}
                  selectedMedia={selectedMedia}
                  isModalVisible={isModalVisible}
                  onCloseModal={() => setIsModalVisible(false)}
                />
              </View>
            )}
          </Pressable>

          {/* Actions */}
          <View style={styles.actionsContainer}>
            <Pressable onPress={handleReplyPress} style={styles.actionItem}>
              <FontAwesome name="comment-o" size={10} color={theme.colors.gray} />
              <Text style={styles.actionText}>{post.children}</Text>
            </Pressable>
            
            <Pressable
              onPress={handleVote}
              style={[styles.actionItem, isVoting && styles.disabledButton]}
              disabled={isVoting || isLiked}
            >
              {isVoting ? (
                <ActivityIndicator size="small" color={theme.colors.green} />
              ) : (
                <>
                  <Text style={[styles.voteCount, { color: isLiked ? theme.colors.green : theme.colors.gray }]}>
                    {voteCount}
                  </Text>
                  <FontAwesome
                    name="arrow-up"
                    size={10}
                    color={isLiked ? theme.colors.green : theme.colors.gray}
                  />
                </>
              )}
            </Pressable>
          </View>
        </View>
      </View>

      {/* Reply Composer - shown when replying to this specific comment */}
      {showReplyComposer && (
        <ReplyComposer
          parentAuthor={post.author}
          parentPermlink={post.permlink}
          onReplySuccess={handleReplySuccess}
          placeholder={t('feed.reply.placeholder_to_author', { author: post.author })}
          buttonLabel={t('feed.reply.button')}
        />
      )}

      {/* Nested Replies - render recursively if within maxDepth */}
      {post.replies && post.replies.length > 0 && (depth || 0) < (maxDepth || 3) && (
        <View style={styles.nestedRepliesContainer}>
          {post.replies.map((nestedReply, index) => (
            <View key={`${nestedReply.author}/${nestedReply.permlink}-nested-${index}`}>
              <ConversationReply
                post={nestedReply}
                currentUsername={currentUsername}
                depth={(depth || 0) + 1}
                maxDepth={maxDepth}
                onReplySuccess={onReplySuccess}
              />
              {index < post.replies.length - 1 && (
                <View style={styles.nestedReplySeparator} />
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    marginBottom: theme.spacing.xs,
    backgroundColor: theme.colors.card,
    padding: theme.spacing.sm,
  },
  mainLayout: {
    flexDirection: 'row',
  },
  leftColumn: {
    width: 32,
    marginRight: theme.spacing.xs,
  },
  rightColumn: {
    flex: 1,
  },
  profileImage: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
  },
  headerContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
    marginBottom: theme.spacing.xxs,
  },
  pressableContent: {
    // Transparent pressable area for content
  },
  authorText: {
    fontSize: theme.fontSizes.sm,
    fontWeight: 'bold',
    color: theme.colors.text,
    fontFamily: theme.fonts.bold,
  },
  dateText: {
    fontSize: theme.fontSizes.xs,
    color: theme.colors.muted,
  },
  contentContainer: {
    marginBottom: theme.spacing.xxs,
  },
  mediaContainer: {
    marginBottom: theme.spacing.xxs,
  },
  actionsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    marginTop: theme.spacing.xxs,
  },
  actionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xxs,
    paddingHorizontal: theme.spacing.xs,
    paddingVertical: 2,
    borderRadius: theme.borderRadius.xs,
  },
  actionText: {
    fontSize: theme.fontSizes.xs,
    color: theme.colors.gray,
  },
  voteCount: {
    fontSize: theme.fontSizes.xs,
    fontWeight: 'bold',
    fontFamily: theme.fonts.bold,
  },
  disabledButton: {
    opacity: 0.7,
  },
  nestedRepliesContainer: {
    marginTop: theme.spacing.xs,
  },
  nestedReplySeparator: {
    height: 1,
    backgroundColor: theme.colors.border,
    marginVertical: theme.spacing.xs,
    marginLeft: 32, // Align with nested reply content
  },
});
