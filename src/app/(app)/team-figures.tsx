import { useState } from 'react';
import { router } from 'expo-router';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { gateAllows, webChannelAllowed } from '../../core/authz';
import { listHidesPeople, showsAsOf, type KpiBreakdown, type KpiValue } from '../../core/insights/kpi';
import { tileValue } from '../../core/insights/tile';
import { hasReportsOnWeb, TEAM_FIGURES_PERMISSIONS, type FilterOptions, type TeamFigurePeriod, type TeamFigures } from '../../core/insights/teamFigures';
import { formatDate, formatDateTime } from '../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Screen, ScreenHeader, SectionLabel } from '../../ui/components';
import { KeptCopyNotice, useCachedRead } from '../../ui/fieldwork';
import { useErrorText } from '../../ui/hooks';
import { KpiTile, reasonText, useFigureCtx } from '../../ui/insights/kpiTile';
import { goHome, InfoNotice } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { font, radius, spacing, useTheme } from '../../ui/theme';

/**
 * PHASE11 §10 / P2: Team figures — the figures of the caller's team for today, this week or this month (tiles, read
 * as the server sends them), and its people with one row each (tap → the member's page). A team filter when the
 * server offers one (§8.2b). Online answers; offline the last answer of this period and team is shown with its time
 * and "Team figures need internet". Either surface key opens it; the server decides every figure's scope.
 */
export default function TeamFiguresRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => gateAllows(s.bootstrap, TEAM_FIGURES_PERMISSIONS));
  return (
    <AllowedGate allowed={allowed} title={t('insights.teamFigures')}>
      <TeamFiguresScreen />
    </AllowedGate>
  );
}

const PERIODS: { value: TeamFigurePeriod; key: string }[] = [
  { value: 'TODAY', key: 'insights.today' },
  { value: 'THIS_WEEK', key: 'insights.week' },
  { value: 'THIS_MONTH', key: 'insights.month' },
];

function TeamFiguresScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const reportsOnWeb = useApp((s) => hasReportsOnWeb(s.bootstrap));
  const web = useApp((s) => webChannelAllowed(s.bootstrap));
  const [period, setPeriod] = useState<TeamFigurePeriod>('THIS_WEEK');
  const [teamId, setTeamId] = useState<string | null>(null);
  // review of 0b6ee8c #4: a change of role, permission or scope while the screen is open asks again (figures and picker)
  const authz = useApp((s) => s.bootstrap?.authzVersion ?? 0);
  const q = { period, teamId };
  const read = useCachedRead<TeamFigures>(() => actions.teamFigures(q), [period, teamId, authz]);
  const teams = useCachedRead<FilterOptions>(
    () => actions.teamFilterOptions().then((data) => ({ cached: { data, fetchedAt: Date.now() } }), (error: unknown) => ({ cached: null, error })),
    [authz],
  );
  const data = read.data;
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const values = data?.values ?? null;
  const items = values?.items ?? [];

  let body;
  if (read.loading && !data) body = <Loading variant="dashboard" count={4} />;
  else if (!data && !online) body = <Empty icon="offline" message={t('insights.offlineTeam')} />;
  else if (!data && read.error) body = <ErrorView message={errorText(read.error)} onRetry={() => void read.reload()} />;
  else if (!values || !items.length) body = <Empty icon="empty" message={t('insights.emptyPeriod')} />;
  else {
    body = (
      <>
        {read.fetchedAt ? (
          <KeptCopyNotice testID="team-figures-stale" fetchedAt={read.fetchedAt} error={read.error} offline={{ title: t('insights.offlineTeam'), body: t('insights.lastAnswer', { time: formatDateTime(read.fetchedAt, i18n.language) }) }} />
        ) : null}
        {showsAsOf(values) ? <Body muted testID="team-figures-as-of">{t('insights.asOf', { time: formatDateTime(values.asOf, i18n.language) })}</Body> : null}
        {values.building ? <Body muted testID="team-figures-building">{t('insights.building')}</Body> : null}
        {values.restated ? <Body muted testID="team-figures-restated">{t('insights.restated', { date: formatDate(values.restated.on, i18n.language) })}</Body> : null}
        <View testID="team-figures-tiles" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {items.map((k) => <KpiTile key={k.code} kpi={k} currency={values.currency} web={web} />)}
        </View>
        {data!.people ? <PeopleList first={data!.people} query={q} currency={values.currency} /> : null}
      </>
    );
  }

  return (
    <Screen testID="team-figures-screen" scroll={false} padded={false} header={<ScreenHeader title={t('insights.teamFigures')} onBack={goBack} backTestID="team-figures-back" />}>
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={read.loading && !!data} onRefresh={() => void read.reload()} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        <Choice
          hideLabel
          label={t('insights.period')}
          testIDPrefix="team-figures-period"
          value={period}
          onChange={(v) => setPeriod(v as TeamFigurePeriod)}
          options={PERIODS.map((p) => ({ value: p.value, label: t(p.key) }))}
        />
        {/* §8.2b: no picker when the scope can never offer a team, or offline (the chosen team stays) */}
        {teams.data?.available && teams.data.items.length && online ? (
          <Choice
            label={t('insights.filterTeam')}
            testIDPrefix="team-figures-team"
            value={teamId ?? ''}
            onChange={(v) => setTeamId(v || null)}
            options={[{ value: '', label: t('insights.allTeams') }, ...teams.data.items.map((o) => ({ value: o.id, label: o.name }))]}
          />
        ) : null}
        {body}
        {reportsOnWeb ? <Body muted testID="team-figures-reports-on-web">{t('insights.openReports')}</Body> : null}
      </ScrollView>
    </Screen>
  );
}

/** The people of the team, one row each, with the total; more pages on demand (online, not kept). */
function PeopleList({ first, query, currency }: { first: KpiBreakdown; query: { period: TeamFigurePeriod; teamId: string | null }; currency: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const ctx = useFigureCtx(currency);
  const [more, setMore] = useState<{ key: string; rows: KpiBreakdown['rows']; page: number }>({ key: '', rows: [], page: 1 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const key = `${query.period}:${query.teamId ?? ''}:${first.generatedAt}`;
  const extra = more.key === key ? more : { key, rows: [], page: 1 };
  // review of 0b6ee8c: a person who moved between pages while paging is listed once (first page wins)
  const seen = new Set<string>();
  const rows = [...first.rows, ...extra.rows].filter((r) => {
    const id = r.key.kind === 'DAY' ? `day:${r.key.date}` : `${r.key.kind}:${r.key.id}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const hasMore = extra.page * first.pagination.pageSize < first.pagination.total;
  const codes = first.columns.map((c) => c.code);
  const cell = (v: KpiValue | undefined) => (v && v.value !== null ? tileValue({ ...v, value: v.value }, ctx) : '—');
  const why = (v: KpiValue | undefined) => (v && v.value === null ? reasonText(v, (k, o) => t(k, o)) : null);
  const loadMore = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await actions.teamPeoplePage(query, codes, extra.page + 1);
      setMore({ key, rows: [...extra.rows, ...next.rows], page: extra.page + 1 });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  if (!rows.length) return <Body muted testID="team-figures-people-empty">{t('insights.noPeople')}</Body>;
  return (
    <View style={{ gap: spacing.sm }} testID="team-figures-people">
      <SectionLabel text={t('insights.people')} />
      {rows.map((r) => {
        if (r.key.kind === 'DAY') return null;
        const person = r.key;
        const open = person.kind === 'USER' && !person.inactive;
        const line = first.columns.map((c) => `${c.label}: ${cell(r.values.find((v) => v.code === c.code))}`).join(' · ');
        return (
          <Card
            key={person.id}
            testID={`team-figures-person-${person.id}`}
            accessibilityLabel={`${person.name}, ${line}`}
            onPress={open ? () => router.push({ pathname: '/(app)/team/member/[userId]', params: { userId: person.id } }) : undefined}
          >
            <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{person.name}</Text>
            <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{line}</Text>
            {r.values.map((v) => (why(v) ? <Text key={v.code} style={{ color: theme.textMuted, fontSize: font.xs }}>{`${v.label}: ${why(v)}`}</Text> : null))}
          </Card>
        );
      })}
      {first.totals.length ? (
        <View testID="team-figures-total" style={{ padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: theme.border, gap: 2 }}>
          <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{t('insights.total')}</Text>
          <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{first.totals.map((v) => `${v.label}: ${cell(v)}`).join(' · ')}</Text>
          {first.totals.some((v) => v.hiddenPeople) ? <Text style={{ color: theme.textMuted, fontSize: font.xs }}>{t('insights.hiddenPeopleGps')}</Text> : null}
        </View>
      ) : null}
      {/* §2.8a: the list can count less than the team's figure; §8.2a: people missing from the list */}
      <Body muted testID="team-figures-total-partial">{t('insights.totalPartial')}</Body>
      {listHidesPeople(first) ? <Body muted testID="team-figures-hidden-people">{t('insights.hiddenPeople')}</Body> : null}
      {hasMore ? (
        online ? (
          <Button testID="team-figures-more" variant="secondary" title={t('insights.more')} loading={busy} onPress={() => void loadMore()} />
        ) : (
          <Body muted testID="team-figures-more-offline">{t('insights.offlineTeam')}</Body>
        )
      ) : null}
      {error ? <Body testID="team-figures-more-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
    </View>
  );
}
