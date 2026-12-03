import React from 'react';
import { View, FlatList, StyleSheet, RefreshControl, ActivityIndicator } from 'react-native';
import { useNotifications } from '~/lib/hooks/useNotifications';
import { useNotificationContext } from '~/lib/notifications-context';
import { NotificationItem } from './NotificationItem';
import { CrosspostNotificationItem } from './CrosspostNotificationItem';
import { Text } from '../ui/text';
import { Button } from '../ui/button';
import { theme } from '~/lib/theme';
import { t } from '~/lib/i18n';
import { useAuth } from '~/lib/auth-provider';
import { useToast } from '~/lib/toast-provider';
import type { UnifiedNotification } from '~/lib/notifications/merge';

export const NotificationsScreen = React.memo(() => {
  const { username } = useAuth();
  const { showToast } = useToast();
  const { onNotificationsMarkedAsRead } = useNotificationContext();
  const {
    notifications,
    isLoading,
    isLoadingMore,
    error,
    unreadCount,
    hasMore,
    refresh,
    loadMore,
    markAsRead,
  } = useNotifications(true); // Disable auto-refresh when on notifications screen

  const handleMarkAsRead = async () => {
    if (unreadCount === 0) return;
    
    try {
      await markAsRead();
      // Immediately clear the badge and refresh it
      onNotificationsMarkedAsRead();
      showToast(t('notif.marked_read'), 'success');
    } catch (error) {
      showToast(t('notif.mark_read_error'), 'error');
    }
  };

  const handleLoadMore = () => {
    if (hasMore && !isLoadingMore) {
      loadMore();
    }
  };

  const renderFooter = () => {
    if (!isLoadingMore) return null;
    
    return (
      <View style={styles.footerLoader}>
        <ActivityIndicator size="small" color={theme.colors.green} />
        <Text style={styles.loadingText}>{t('notif.loading_more')}</Text>
      </View>
    );
  };

  const renderEmptyState = () => {
    if (isLoading) {
      return (
        <View style={styles.emptyContainer}>
          <ActivityIndicator size="large" color={theme.colors.green} />
          <Text style={styles.emptyText}>{t('notif.loading')}</Text>
        </View>
      );
    }

    if (error) {
      return (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>{t('notif.load_error')}</Text>
          <Button onPress={refresh} variant="outline" size="sm">
            <Text style={styles.buttonText}>{t('common.try_again')}</Text>
          </Button>
        </View>
      );
    }

    if (username === 'SPECTATOR') {
      return (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>
            {t('notif.login_required')}
          </Text>
        </View>
      );
    }

    return (
      <View style={styles.emptyContainer}>
        <Text style={styles.emptyText}>
          {t('notif.empty_title')}
        </Text>
        <Text style={styles.emptySubtext}>
          {t('notif.empty_subtitle')}
        </Text>
      </View>
    );
  };

  const renderHeader = () => {
    if (notifications.length === 0) return null;

    return (
      <View style={styles.header}>
        <Text style={styles.headerTitle}>
          {t('notif.header')}
        </Text>
        {unreadCount > 0 && (
          <Button 
            onPress={handleMarkAsRead}
            variant="outline"
            size="sm"
          >
            <Text style={styles.buttonText}>{t('notif.mark_all_read')}</Text>
          </Button>
        )}
      </View>
    );
  };

  const renderUnifiedItem = ({ item }: { item: UnifiedNotification }) =>
    item.kind === 'hive' ? (
      <NotificationItem notification={item.data} />
    ) : (
      <CrosspostNotificationItem notification={item.data} />
    );

  return (
    <View style={styles.container}>
      <FlatList
        data={notifications}
        keyExtractor={(item) => item.id}
        renderItem={renderUnifiedItem}
        ListHeaderComponent={renderHeader}
        ListEmptyComponent={renderEmptyState}
        ListFooterComponent={renderFooter}
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.1}
        refreshControl={
          <RefreshControl
            refreshing={isLoading && notifications.length > 0}
            onRefresh={refresh}
            tintColor={theme.colors.green}
            colors={[theme.colors.green]}
          />
        }
        contentContainerStyle={styles.contentContainer}
        showsVerticalScrollIndicator={false}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  contentContainer: {
    padding: theme.spacing.md,
    flexGrow: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
    paddingBottom: theme.spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  headerTitle: {
    fontSize: theme.fontSizes.lg,
    fontFamily: theme.fonts.bold,
    color: theme.colors.text,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.lg,
  },
  emptyText: {
    fontSize: theme.fontSizes.md,
    color: theme.colors.text,
    textAlign: 'center',
    marginBottom: theme.spacing.sm,
    fontFamily: theme.fonts.regular,
  },
  emptySubtext: {
    fontSize: theme.fontSizes.sm,
    color: theme.colors.muted,
    textAlign: 'center',
    marginBottom: theme.spacing.md,
  },
  buttonText: {
    fontSize: theme.fontSizes.sm,
    fontFamily: theme.fonts.regular,
  },
  footerLoader: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.md,
    gap: theme.spacing.xs,
  },
  loadingText: {
    fontSize: theme.fontSizes.sm,
    color: theme.colors.muted,
    fontFamily: theme.fonts.regular,
  },
});
