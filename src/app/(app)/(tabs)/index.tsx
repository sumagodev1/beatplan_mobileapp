import { router } from 'expo-router';
import { Linking, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday, startFieldWorkStep, trackBreaks } from '../../../core/app';
import { needsTrackingConsent } from '../../../core/fieldwork/tracking';
import { formatDateTime, formatDay, formatTime } from '../../../i18n';
import {
  ArrowCircle, Avatar, Body, Button, Card, ErrorView, IconChip, Loading, Pill, QuickAction, Row, Screen, SectionTitle, StatTile,
  HEADING_MAX_FONT_SCALE,
} from '../../../ui/components';
import { useDrawer } from '../../../ui/drawerContext';
import { Icon } from '../../../ui/icons';
import { font, headingLineHeight, radius, shadow, spacing, TOUCH_MIN, useTheme } from '../../../ui/theme';
import { useLocalQuery } from '../../../ui/hooks';
import { greetingKey } from '../../../ui/greeting';
import { orgTimeZone } from '../../../core/orgTime';
import { ModuleNoticeBanner, SubscriptionInactiveCard } from '../../../ui/moduleGate';
import { PermissionWarningCard } from '../../../ui/devicePermission';
import { NotificationRationaleCard } from '../../../ui/pushToast';
import { HomeCards } from '../../../ui/homeCards';
import { visibleHomeCards, visibleHomeSections, visibleQuickActions } from '../../../ui/navItems';
import { attentionTotal, issueTotal, unsyncedTotal } from '../../../core/sync/types';
import { showsSubscriptionInactive } from '../../../core/modules';
import { asksRouteSharing } from '../../../core/tracking/routeSharing';
import { RouteSharingCard } from '../../../ui/routeSharingCard';
import { useFieldAction } from '../../../ui/permissionGate';
import { achievementTone, homeTargets } from '../../../core/targets';
import { dayProgress, isRejectedVisit, ownDayCounts, visitPhase } from '../../../core/visitProgress';
import { visitCountsText } from '../../../ui/visitCounts';
import { useTargetName, useTargetFormat } from '../../../ui/targets';

/** Split a list into rows of `n`. */
function chunk<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}


export default function Home() {
  const { t, i18n } = useTranslation();
  const boot = useApp((s) => s.bootstrap);
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const gate = useApp((s) => s.gate);
  const counts = useApp((s) => s.counts);
  const modules = useApp((s) => s.bootstrap?.modules);
  // Home shows only what the organization's modules AND the user's permissions allow (PHASE3 §4, PHASE4 §7–8).
  // M-M3: subscription not active (or no module at all) → one calm state instead of empty tiles.
  const inactive = showsSubscriptionInactive(boot);
  // Home shows only what the organization's modules enable (PHASE3_CONTRACT §4); Sync is always there.
  const sections = visibleHomeSections(modules, boot);
  const quick = visibleQuickActions(modules, boot);
  // New customer is a field action: the location disclosure comes first when it is still needed (PHASE4 §7).
  const fieldAction = useFieldAction();
  const drawer = useDrawer();
  // Review L12: the organization's day (tenant time zone), never the device date.
  const today = useOrgToday();
  const theme = useTheme();
  const meId = boot?.user.id ?? null;
  const fieldStep = startFieldWorkStep(boot);
  const breaksOn = trackBreaks(boot);
  const asksRoute = useApp((s) => asksRouteSharing(s.routeSharing));
  const trackerProblem = useApp((s) => (s.tracker.reason === 'PERMISSION' || s.tracker.reason === 'SIMULATION_REFUSED' ? s.tracker.reason : null));
  const consentMissing = useApp((s) => needsTrackingConsent(s.trackingConfig));
  const { data, error, reload } = useLocalQuery(async () => {
    // Review B4: only my own visits (a manager's phone also holds the team's).
    // Review 2 #8: the working day — an open day carried past midnight (P10-MF17 / MF20) — not only today's row.
    const [att, visits, plans] = await Promise.all([actions.workingDay().then((w) => w.day), repos.visits.listForDate(today, meId ? { mine: meId } : undefined), repos.plans.overlapping(today, today)]);
    const fieldStartedAt = att && fieldStep ? await actions.fieldWorkStartedAt().catch(() => null) : null;
    // PHASE9 §3.3: a running break on the open day (policy attendance.trackBreaks).
    const onBreakSince = breaksOn && att?.checkInAt && !att.checkOutAt ? ((await actions.dayBreaks().catch(() => null))?.onBreakSince ?? null) : null;
    return { att, visits, plans, fieldStartedAt, onBreakSince };
  }, [today, meId, fieldStep, breaksOn]);
  const fieldStartedAt = data?.fieldStartedAt ?? null;

  const visits = data?.visits ?? [];
  // Done = DONE category only; a missed / cancelled visit is closed but never counted as done (simulator run).
  // H3: a visit closed on the phone counts as done only once the server took it (waiting / refused are not done).
  const { waiting, refused } = dayProgress(boot, visits);
  // One definition with the server (P11-M102): planned done of planned, unplanned apart; the same numbers as on Beat.
  const dayCounts = ownDayCounts(boot, visits, data?.plans ?? []);
  const progress = t('visitCount.done', { counts: visitCountsText(t, dayCounts, i18n.language) });
  const next = visits.find((v) => visitPhase(boot, v) === 'open' && !isRejectedVisit(v));
  const att = data?.att;
  const attStatus = att?.checkOutAt
    ? t('home.checkedOutAt', { time: formatTime(att.checkOutAt, i18n.language) })
    : att?.checkInAt
      ? t('home.checkedInAt', { time: formatTime(att.checkInAt, i18n.language) })
      : t('home.notCheckedIn');
  const unsynced = unsyncedTotal(counts);
  // Alerts (bell dot, pending card) leave out work on hold: it is not the user's issue (M-M1).
  const attention = attentionTotal(counts);
  const issues = counts.conflicts + issueTotal(counts);
  const name = boot?.user.name ?? '';

  const heroTitle = next
    ? (next.customerName ?? t('visit.customerNotHere'))
    : refused
      ? t('home.visitsRefused', { count: refused })
      : waiting
        ? t('home.visitsWaitingSync', { count: waiting })
        : visits.length
          ? t('home.allDone')
          : t('beat.empty');
  const heroCaption = next ? t('home.nextVisit') : t('home.todayVisits');
  const heroA11y = [heroCaption, heroTitle, next?.customerAddress, next ? progress : null].filter(Boolean).join(', ');

  return (
    <Screen testID="home-screen">
      {/* Header: avatar opens the drawer; greeting + name; bell opens the Sync centre (dot = work waiting). */}
      <Row style={{ gap: spacing.md }}>
        <Pressable
          testID="drawer-open"
          accessibilityRole="button"
          accessibilityLabel={t('drawer.open')}
          onPress={drawer?.open}
          hitSlop={4}
          style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
        >
          <Avatar name={name} size={TOUCH_MIN + 4} tone="solid" />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t(greetingKey(zone))}</Text>
          <Text accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: theme.text, fontSize: font.xl, lineHeight: headingLineHeight(font.xl, i18n.language), fontWeight: '800' }}>
            {name}
          </Text>
        </View>
        <Pressable
          testID="home-alerts"
          accessibilityRole="button"
          accessibilityLabel={attention > 0 ? t('home.alerts', { count: attention }) : t('home.alertsNone')}
          onPress={() => router.navigate('/(app)/(tabs)/sync')}
          style={({ pressed }) => ({ width: TOUCH_MIN, height: TOUCH_MIN, borderRadius: TOUCH_MIN / 2, backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1, ...shadow(theme) })}
        >
          <Icon name="bell" size={20} color={theme.text} />
          {attention > 0 ? <View style={{ position: 'absolute', top: 12, right: 13, width: 9, height: 9, borderRadius: 5, backgroundColor: theme.accent, borderWidth: 1.5, borderColor: theme.surface }} /> : null}
        </Pressable>
      </Row>
      {boot?.tenant.name ? <Body muted style={{ marginTop: -spacing.xs }}>{boot.tenant.name}</Body> : null}
      <ModuleNoticeBanner />
      <PermissionWarningCard />
      <NotificationRationaleCard />

      {gate?.kind === 'RECOMMENDED_UPDATE' ? (
        <Card testID="recommended-update-banner">
          <Row>
            <IconChip name="update" size={40} />
            <View style={{ flex: 1 }}>
              <Body style={{ fontWeight: '700' }}>{t('gate.recommendedTitle')}</Body>
              <Body muted>{t('gate.recommendedBody', { version: gate.latestVersionName })}</Body>
            </View>
          </Row>
          <Row>
            <Button title={t('gate.updateNow')} onPress={() => Linking.openURL(gate.storeUrl)} style={{ flex: 1 }} />
            <Button testID="recommended-later" title={t('gate.later')} variant="secondary" onPress={() => actions.dismissRecommended(gate.latestBuild)} style={{ flex: 1 }} />
          </Row>
        </Card>
      ) : null}

      {inactive ? <SubscriptionInactiveCard /> : null}
      {!inactive && error ? <ErrorView message={t('common.loadFailed')} onRetry={reload} /> : null}
      {!inactive && data === null && !error ? <Loading variant="dashboard" /> : null}
      {!inactive && data !== null ? (
        <>
          {/* Hero: next stop of today's beat, in the dark brand colour, with a round arrow button. */}
          {sections.has('hero') ? (
          <Pressable
            testID={next ? 'start-next-visit' : 'home-hero'}
            accessibilityRole="button"
            accessibilityLabel={heroA11y}
            accessibilityHint={next ? t('home.openVisit') : undefined}
            onPress={() => (next ? router.push(`/(app)/visit/${next.id}`) : router.navigate('/(app)/(tabs)/beat'))}
            style={({ pressed }) => ({ backgroundColor: theme.hero, borderRadius: radius.xl, padding: spacing.xl, gap: spacing.md, opacity: pressed ? 0.94 : 1, ...shadow(theme, 'float') })}
          >
            {/* Wraps at the large accessibility text sizes instead of pushing "Stop n" out of the card. */}
            <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap', rowGap: spacing.sm }}>
              <View style={{ backgroundColor: theme.heroButton, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Icon name="visit" size={14} color={theme.onHero} />
                <Text style={{ color: theme.onHero, fontSize: font.xs, fontWeight: '700' }}>{heroCaption}</Text>
              </View>
              {next && next.sequence !== null ? <Text style={{ color: theme.onHeroMuted, fontSize: font.sm, fontWeight: '600' }}>{t('beat.sequence', { n: next.sequence })}</Text> : null}
            </Row>
            <View style={{ gap: 4 }}>
              <Text style={{ color: theme.onHeroMuted, fontSize: font.sm }}>{formatDay(new Date(), i18n.language)}</Text>
              <Text numberOfLines={2} maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: theme.onHero, fontSize: next ? font.xxl : font.lg, lineHeight: headingLineHeight(next ? font.xxl : font.lg, i18n.language, 1.2), fontWeight: '800' }}>
                {heroTitle}
              </Text>
              {next?.customerAddress ? <Text numberOfLines={1} style={{ color: theme.onHeroMuted, fontSize: font.sm }}>{next.customerAddress}</Text> : null}
            </View>
            <Row style={{ justifyContent: 'space-between' }}>
              <Row style={{ flex: 1 }}>
                <Icon name="checklist" size={16} color={theme.onHeroMuted} />
                <Text style={{ flex: 1, color: theme.onHeroMuted, fontSize: font.sm, fontWeight: '600' }}>
                  {visits.length ? progress : t('home.noNext')}
                </Text>
              </Row>
              <ArrowCircle />
            </Row>
          </Pressable>
          ) : null}

          {/* One tappable card, no button inside it (no nested touch targets); the label carries the status. */}
          {sections.has('attendance-card') ? (
          <Card
            onPress={() => router.push('/(app)/attendance')}
            testID="home-attendance"
            accessibilityLabel={[t('home.attendance'), attStatus, data?.onBreakSince ? t('home.onBreakSince', { time: formatTime(data.onBreakSince, i18n.language) }) : null].filter(Boolean).join(', ')}
            accessibilityHint={!att?.checkInAt ? t('home.openAttendance') : undefined}
          >
            <Row style={{ gap: spacing.md }}>
              <IconChip name="attendance" tone={att?.checkInAt ? 'primary' : 'warning'} />
              <View style={{ flex: 1, gap: 2 }}>
                <Body style={{ fontWeight: '700' }}>{t('home.attendance')}</Body>
                <Body muted style={{ fontSize: font.sm }}>{attStatus}</Body>
                {data?.onBreakSince ? <Body testID="home-on-break" style={{ color: theme.warning, fontWeight: '700', fontSize: font.sm }}>{t('home.onBreakSince', { time: formatTime(data.onBreakSince, i18n.language) })}</Body> : null}
                {!att?.checkInAt ? <Body style={{ color: theme.primaryText, fontWeight: '700', fontSize: font.sm }}>{t('home.openAttendance')}</Body> : null}
              </View>
              <Icon name="chevronRight" size={16} color={theme.textMuted} />
            </Row>
          </Card>
          ) : null}

          {/* PHASE10 §1.2 #11/#12: Start field work after check-in, when the policy step is on. */}
          {fieldStep && att?.checkInAt && !att.checkOutAt && !fieldStartedAt ? (
            <Card testID="home-field-start" onPress={() => router.push('/(app)/field-start')} accessibilityLabel={t('fieldStart.title')}>
              <Row style={{ gap: spacing.md }}>
                <IconChip name="route" tone="warning" />
                <View style={{ flex: 1, gap: 2 }}>
                  <Body style={{ fontWeight: '700' }}>{t('fieldStart.title')}</Body>
                  <Body muted style={{ fontSize: font.sm }}>{t('fieldStart.homeHint')}</Body>
                </View>
                <Icon name="chevronRight" size={16} color={theme.textMuted} />
              </Row>
            </Card>
          ) : null}
          {consentMissing ? (
            <Card testID="home-tracking-consent" onPress={() => router.push('/(app)/location-disclosure?from=action')} accessibilityLabel={t(att?.checkInAt && !att.checkOutAt ? 'tracking.consentAgain' : 'tracking.reason.CONSENT_REQUIRED')}>
              <Body style={{ color: theme.danger, fontWeight: '700' }}>{t(att?.checkInAt && !att.checkOutAt ? 'tracking.consentAgain' : 'tracking.reason.CONSENT_REQUIRED')}</Body>
            </Card>
          ) : null}
          {trackerProblem ? (
            <Card testID="home-tracking-off" onPress={() => router.push('/(app)/permissions')} accessibilityLabel={t(`tracking.reason.${trackerProblem}`)}>
              <Body style={{ color: theme.danger, fontWeight: '700' }}>{t(`tracking.reason.${trackerProblem}`)}</Body>
            </Card>
          ) : null}

          {asksRoute ? <RouteSharingCard /> : null}

          {sections.has('targets-card') ? <HomeTargetsCard /> : null}
          <HomeCards cards={visibleHomeCards(boot)} />

          <SectionTitle
            title={t('home.overview')}
            action={sections.has('hero') ? { label: t('common.seeAll'), onPress: () => router.navigate('/(app)/(tabs)/beat'), testID: 'home-see-beat' } : undefined}
          />
          <Card>
            <Row style={{ gap: spacing.sm, alignItems: 'stretch' }}>
              {sections.has('stat-planned') ? <StatTile testID="stat-planned" icon="route" value={dayCounts.planned} label={t('home.planned')} /> : null}
              {sections.has('stat-done') ? <StatTile testID="stat-done" icon="check" value={dayCounts.done} label={t('home.done')} /> : null}
              <StatTile testID="stat-to-sync" icon="cloudUpload" value={unsynced} label={t('home.toSync')} tone={issues ? 'danger' : attention ? 'warning' : 'primary'} />
            </Row>
          </Card>
        </>
      ) : null}

      <SectionTitle title={t('home.quickAccess')} />
      {/* PHASE8: up to 6 tiles → rows of at most 4 so every tile keeps its size on a narrow phone. */}
      {chunk(
        [
          quick.includes('attendance') ? <QuickAction key="att" testID="quick-attendance" icon="attendance" label={t('home.attendance')} onPress={() => router.push('/(app)/attendance')} /> : null,
          quick.includes('new-customer') ? <QuickAction key="new" testID="quick-new-customer" icon="storeAdd" label={t('customers.add')} onPress={() => fieldAction(() => router.push('/(app)/customer-new'))} /> : null,
          quick.includes('targets') ? <QuickAction key="targets" testID="quick-targets" icon="target" label={t('targets.short')} onPress={() => router.push('/(app)/targets')} /> : null,
          quick.includes('issues') ? <QuickAction key="issues" testID="quick-issues" icon="issue" label={t('issues.short')} onPress={() => router.push('/(app)/issues')} /> : null,
          <QuickAction key="sync" testID="quick-sync" icon="sync" label={t('tabs.sync')} badge={attention} onPress={() => router.navigate('/(app)/(tabs)/sync')} />,
          <QuickAction key="lang" testID="quick-language" icon="language" label={t('profile.language')} onPress={() => router.push('/language')} />,
        ].filter(Boolean),
        4,
      ).map((row, i) => (
        <Row key={i} style={{ alignItems: 'flex-start', gap: spacing.sm }}>
          {row}
          {/* keep tile width equal on a short last row */}
          {Array.from({ length: 4 - row.length }, (_, k) => <View key={`pad-${k}`} style={{ flex: 1 }} />)}
        </Row>
      ))}

      {attention > 0 ? (
        <Card testID="home-pending-sync" onPress={() => router.navigate('/(app)/(tabs)/sync')} accessibilityLabel={`${t('home.pendingSync')}, ${attention}`}>
          <Row style={{ gap: spacing.md }}>
            <IconChip name="sync" tone="warning" size={40} />
            <Body style={{ fontWeight: '700', flex: 1 }}>{t('home.pendingSync')}</Body>
            <Pill tone={issues ? 'danger' : 'warning'} label={String(attention)} />
          </Row>
        </Card>
      ) : null}
      {counts.held > 0 ? (
        <Card testID="home-on-hold" onPress={() => router.navigate('/(app)/(tabs)/sync')} accessibilityLabel={t('home.onHold', { count: counts.held })}>
          <Row style={{ gap: spacing.md }}>
            <IconChip name="pending" tone="primary" size={40} />
            <Body style={{ fontWeight: '700', flex: 1 }}>{t('sync.tab.hold')}</Body>
            <Pill tone="info" label={String(counts.held)} />
          </Row>
        </Card>
      ) : null}
    </Screen>
  );
}

/**
 * PHASE8 §3: "My targets" on Home — this month's figures per target type from the copy kept on the phone (offline too),
 * refreshed when the targets screen is opened online. No invented "overall" mean (review M10): each type shows its own
 * achievement. A copy of an ended period is never shown as current: the card asks to open the screen instead. Tap → My
 * targets.
 */
function HomeTargetsCard() {
  const { t, i18n } = useTranslation();
  const fmt = useTargetFormat();
  const nameOf = useTargetName();
  const theme = useTheme();
  const today = useOrgToday();
  const { data } = useLocalQuery(() => actions.cachedTargets('MONTH'), []);
  const view = homeTargets(data ?? null, today);
  const rows = view.state === 'current' ? view.rows.slice(0, 3) : [];
  const caption =
    view.state === 'stale' ? t('targets.homeStale')
    : rows.length ? t('targets.homeAsOf', { time: formatDateTime(view.state === 'current' ? view.fetchedAt : 0, i18n.language) })
    : t('targets.homeOpen');
  const parts = rows.map((r) => `${nameOf(r)} ${r.achievementPct !== null ? fmt(r.achievementPct, 'PERCENT') : '—'}`);
  return (
    <Card testID="home-targets" onPress={() => router.push('/(app)/targets')} accessibilityLabel={[t('targets.title'), ...parts, caption].join(', ')}>
      <Row style={{ gap: spacing.md }}>
        <IconChip name="target" tone="primary" />
        <View style={{ flex: 1, gap: 2 }}>
          <Body style={{ fontWeight: '700' }}>{t('targets.title')}</Body>
          <Body muted testID="home-targets-caption" style={{ fontSize: font.sm }}>{caption}</Body>
        </View>
        <Icon name="chevronRight" size={16} color={theme.textMuted} />
      </Row>
      {rows.map((r) => {
        const tone = achievementTone(r.achievementPct);
        return (
          <View key={r.typeCode} testID={`home-target-${r.typeCode}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: font.sm }}>{nameOf(r)}</Text>
            <Pill tone={tone === 'neutral' ? 'neutral' : tone} label={r.achievementPct !== null ? fmt(r.achievementPct, 'PERCENT') : '—'} />
          </View>
        );
      })}
    </Card>
  );
}
