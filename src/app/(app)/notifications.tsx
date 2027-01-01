import { useCallback, useEffect, useState } from 'react';
import { router, type Href } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import type { NotificationItem } from '../../core/fieldwork/contract';
import { notificationText } from '../../core/fieldwork/notifications';
import { label } from '../../core/workflow/workflow';
import { formatDateTime } from '../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, OfflineBanner, Pill, Row, Screen, ScreenHeader } from '../../ui/components';
import { useErrorText } from '../../ui/hooks';
import { goHome, ModuleGate } from '../../ui/moduleGate';
import { spacing, useTheme } from '../../ui/theme';

/**
 * In-app notifications (PHASE9_CONTRACT §2 / §10.2): my own inbox, newest first, mark one or all as read; the unread
 * count is the drawer badge. Own data only — no permission needed beyond being signed in; module `notifications`.
 * Online: fetched (`GET /me/notifications`, keyset paged). Offline: the last fetched list (read-only, marked offline).
 * A notification's link is only a route: the target screen re-checks access when it opens (§2).
 */
export default function NotificationsRoute() {
  return (
    <ModuleGate module="notifications">
      <Notifications />
    </ModuleGate>
  );
}

function Notifications() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const unread = useApp((s) => s.notificationsUnread);
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const load = useCallback(async () => {
    if (!online) {
      // Offline: the last fetched list, never an empty screen while something is stored.
      await actions.cachedNotifications().then((c) => {
        setItems(c);
        setNext(null);
      });
      return;
    }
    await actions.loadNotifications(null).then(
      (p) => {
        setItems(p.items);
        setNext(p.nextCursor);
        setError(null);
      },
      async (e: unknown) => {
        setError(e);
        const cached = await actions.cachedNotifications();
        if (cached.length) setItems(cached);
      },
    );
  }, [online]);
  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);
  const loadMore = useCallback(async () => {
    if (!next || moreBusy || !online) return;
    setMoreBusy(true);
    try {
      const p = await actions.loadNotifications(next, items ?? []);
      setItems(p.items);
      setNext(p.nextCursor);
    } catch (e) {
      setActionError(e);
    } finally {
      setMoreBusy(false);
    }
  }, [next, moreBusy, online, items]);

  async function open(n: NotificationItem) {
    setActionError(null);
    if (!n.readAt && online) {
      try {
        setItems(await actions.markNotificationsRead([n.id]));
      } catch (e) {
        setActionError(e);
      }
    }
    const link = actions.notificationLink(n.link, n.eventCode, n.templateKey);
    if (link) router.push((link.params ? { pathname: link.pathname, params: link.params } : link.pathname) as Href);
  }
  async function markAll() {
    setMarkingAll(true);
    setActionError(null);
    try {
      setItems(await actions.markNotificationsRead(null));
    } catch (e) {
      setActionError(e);
    } finally {
      setMarkingAll(false);
    }
  }

  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const hasUnread = (items ?? []).some((n) => !n.readAt) || unread > 0;
  const header = (
    <ScreenHeader title={t('notifications.title')} onBack={goBack} backTestID="notifications-back">
      {hasUnread ? (
        <Button testID="notifications-read-all" variant="secondary" icon="check" title={t('notifications.markAll')} disabled={!online} loading={markingAll} onPress={() => void markAll()} />
      ) : null}
    </ScreenHeader>
  );

  let body;
  if (items === null && !error) body = <Loading variant="list" />;
  else if (items === null && error) body = <ErrorView message={errorText(error)} onRetry={() => void refresh()} />;
  else {
    body = (
      <FlatList
        data={items ?? []}
        keyExtractor={(n) => n.id}
        onEndReachedThreshold={0.5}
        onEndReached={() => void loadMore()}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={theme.primary} colors={[theme.primary]} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm }}>
            {error ? <Body muted testID="notifications-stale">{t('notifications.stale')}</Body> : null}
            {actionError ? <Body testID="notifications-action-error">{errorText(actionError)}</Body> : null}
          </View>
        }
        ListFooterComponent={next ? <Button testID="notifications-more" variant="secondary" title={t('notifications.loadMore')} loading={moreBusy} onPress={() => void loadMore()} /> : undefined}
        ListEmptyComponent={<Empty icon="bell" message={online ? t('notifications.empty') : t('notifications.emptyOffline')} />}
        renderItem={({ item }) => {
          const unreadRow = !item.readAt;
          const named = item.eventLabels ? label(item.eventLabels, i18n.language, item.eventCode) : null;
          const event = named === item.eventCode ? null : named; // never the bare code
          const sent = notificationText(item, i18n.language);
          // an organization's own title of nothing but a variable without a value
          const text = { title: sent.title.trim() || event || t('notifications.untitled'), body: sent.body.trim() };
          return (
            <Card
              testID={`notification-${item.id}`}
              onPress={() => void open(item)}
              accessibilityLabel={[unreadRow ? t('notifications.unread') : null, text.title, text.body].filter(Boolean).join(', ')}
              selected={unreadRow}
            >
              <Row style={{ flexWrap: 'wrap' }}>
                <Body style={{ flex: 1, fontWeight: unreadRow ? '700' : '400' }}>{text.title}</Body>
                {unreadRow ? <Pill tone="primary" label={t('notifications.new')} testID={`notification-${item.id}-new`} /> : null}
                {item.urgent ? <Pill tone="danger" label={t('notifications.urgent')} /> : null}
              </Row>
              {text.body ? <Body muted>{text.body}</Body> : null}
              <Body muted>{[event, item.createdAt ? formatDateTime(item.createdAt, i18n.language) : null].filter(Boolean).join(' · ')}</Body>
            </Card>
          );
        }}
      />
    );
  }

  return (
    <Screen testID="notifications-screen" scroll={false} padded={false} header={header}>
      {!online ? <OfflineBanner /> : null}
      {body}
    </Screen>
  );
}
