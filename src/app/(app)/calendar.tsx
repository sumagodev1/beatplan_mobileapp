import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../core/app';
import { isNoAccess } from '../../core/api/types';
import { hasAnyPermission } from '../../core/authz';
import { WEEKDAYS } from '../../core/calendar';
import {
  basisKey, CALENDAR_LAYERS, cellOf, marks, monthGrid, monthOf, shiftMonth, targetOf, weekdayOrder, type CalendarAnswer, type CalendarCell, type CalendarLayer,
} from '../../core/insights/calendar';
import { MAP_LAYER_KEYS } from '../../core/insights/layerMap';
import type { FilterOptions } from '../../core/insights/teamFigures';
import { formatDateTime, formatDay, formatDecimal, formatMonth, formatTime } from '../../i18n';
import { weekdayName } from '../../ui/calendarCard';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Row, Screen, ScreenHeader, SearchBar, SectionLabel } from '../../ui/components';
import { useCachedRead } from '../../ui/fieldwork';
import { useErrorText } from '../../ui/hooks';
import { goHome, InfoNotice } from '../../ui/moduleGate';
import { PeriodNav } from '../../ui/periodNav';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../ui/theme';

/**
 * PHASE11 §7.1 / §10 / P3: the calendar. A month with a mark per layer that has something on a day (each layer its own
 * shape, so colour is never the only sign), the organization's days off, and the chosen day as a list: per layer the
 * count the server sent (a KPI of that day) and, for one person, the items behind it — tap opens the existing screen.
 * Own calendar: no key; a manager may choose a person of the team (§8.2b; searched on the server when there are more
 * than one page). Offline: the own month from its last copy with the time it was read; another person's calendar is
 * online only (§10). A count the server does not know is "—", never 0.
 */
/** How long typing rests before the people are searched on the server. */
const PEOPLE_SEARCH_WAIT_MS = 350;

export default function CalendarRoute() {
  return <CalendarScreen />;
}

/** Seven columns: at the largest text sizes a number or a weekday would break inside ("1/0"); the chosen day below grows fully. */
const GRID_MAX_FONT_SCALE = 1.3;

/** One shape per layer (dots with shape, §10). */
export const LAYER_MARK: Record<CalendarLayer, string> = {
  planned_visits: '○',
  completed_visits: '●',
  pending_visits: '▲',
  tasks: '■',
  leave: '◆',
  attendance: '✓',
};

function CalendarScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const authz = useApp((s) => s.bootstrap?.authzVersion ?? 0);
  const myId = useApp((s) => s.me?.user.id ?? null);
  const orgToday = useOrgToday();
  const [month, setMonth] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const shownMonth = month ?? monthOf(orgToday).month;
  const read = useCachedRead<CalendarAnswer>(() => actions.calendar(shownMonth, person?.id ?? null), [shownMonth, person?.id, authz]);
  // P3 review: the server gives a page of 50; more people are found by searching (name or code) on the server
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setSearch(typed.trim()), PEOPLE_SEARCH_WAIT_MS);
    return () => clearTimeout(h);
  }, [typed]);
  const people = useCachedRead<FilterOptions>(
    () => actions.placePeople('CALENDAR', search || null).then((data) => ({ cached: { data, fetchedAt: Date.now() } }), (error: unknown) => ({ cached: null, error })),
    [authz, search],
  );
  // once somebody was offered, the choice (and its search) stays while a search loads or finds nobody
  const [offered, setOffered] = useState(false);
  if (!offered && people.data?.available && people.data.items.length) setOffered(true);
  const searchable = offered && (search !== '' || typed !== '' || !!people.data?.hasMore);
  const peopleItems = people.data?.items ?? [];
  const data = read.data;
  // P3 review should 1: today is the organization's today of this moment, never the one a kept copy was read on
  const today = orgToday;
  const selected = day && data && day >= data.from && day <= data.to ? day : today && data && today >= data.from && today <= data.to ? today : data?.from ?? null;
  const stale = !!data && (!online || !!read.error);
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const go = (n: number) => {
    setMonth(shiftMonth(shownMonth, n));
    setDay(null);
  };

  let body;
  if (read.loading && !data) body = <Loading variant="list" count={5} />;
  else if (!data && isNoAccess(read.error)) body = <Empty icon="lock" message={t('workCalendar.noAccess')} />;
  else if (!data && !online) body = <Empty icon="offline" message={person ? t('workCalendar.offlineOther', { name: person.name }) : t('workCalendar.offlineEmpty')} />;
  else if (!data) body = <ErrorView message={errorText(read.error)} onRetry={() => void read.reload()} />;
  else {
    body = (
      <>
        {stale && read.fetchedAt ? (
          <InfoNotice testID="calendar-stale" title={t('insights.lastAnswer', { time: formatDateTime(read.fetchedAt, i18n.language) })} body={data.asOf ? t('insights.asOf', { time: formatDateTime(data.asOf, i18n.language) }) : undefined} />
        ) : null}
        <Month answer={data} selected={selected} onSelect={setDay} />
        <Legend answer={data} />
        <Body muted testID="calendar-basis">{t(basisKey(data), { name: data.subject.name })}</Body>
        {data.mixed ? <Body muted testID="calendar-mixed">{t('workCalendar.mixed')}</Body> : null}
        <Omitted answer={data} />
        {selected ? <Day answer={data} date={selected} person={person} /> : null}
      </>
    );
  }

  return (
    <Screen testID="calendar-screen" scroll={false} padded={false} header={<ScreenHeader title={t('insights.calendar')} subtitle={person?.name ?? null} onBack={goBack} backTestID="calendar-back" />}>
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={read.loading && !!data} onRefresh={() => void read.reload()} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        {/* §10: managers may choose a person (online; offered only when the scope has somebody) */}
        {searchable && online ? (
          <SearchBar testID="calendar-person-search" label={t('workCalendar.whose')} placeholder={t('workCalendar.searchPeople')} value={typed} onChangeText={setTyped} />
        ) : null}
        {/* P3 review: a search that found nobody or failed says so; a failed one can be tried again */}
        {searchable && online && search !== '' && !people.loading && people.error ? (
          <Row style={{ alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Body muted testID="calendar-person-search-failed">{t('workCalendar.searchFailed')}</Body>
            <Button testID="calendar-person-search-retry" variant="ghost" icon="refresh" title={t('common.retry')} onPress={() => void people.reload()} />
          </Row>
        ) : null}
        {searchable && online && search !== '' && !people.loading && !people.error && !peopleItems.some((o) => o.id !== myId) ? (
          <Body muted testID="calendar-person-search-none">{t('workCalendar.searchNone', { q: search })}</Body>
        ) : null}
        {/* offline only "Me" (and the person chosen before) can be chosen: another person's calendar needs internet */}
        {offered && (online || person) ? (
          <Choice
            label={t('workCalendar.whose')}
            testIDPrefix="calendar-person"
            value={person?.id ?? ''}
            onChange={(v) => {
              const p = peopleItems.find((x) => x.id === v);
              if (v && !p) return; // still the person chosen before the search
              setPerson(p ? { id: p.id, name: p.name } : null);
              setDay(null);
            }}
            options={[
              { value: '', label: t('workCalendar.me') },
              // the chosen person stays offered while a search shows others
              ...(person && (!online || !peopleItems.some((o) => o.id === person.id)) ? [{ value: person.id, label: person.name }] : []),
              ...(online ? peopleItems.filter((o) => o.id !== myId).map((o) => ({ value: o.id, label: o.name })) : []),
            ]}
          />
        ) : null}
        <PeriodNav
          testID="calendar"
          titleTestID="calendar-month"
          title={formatMonth(shownMonth, i18n.language)}
          prev={t('workCalendar.prevMonth')}
          next={t('workCalendar.nextMonth')}
          onPrev={() => go(-1)}
          onNext={() => go(1)}
        />
        {body}
      </ScrollView>
    </Screen>
  );
}

const offWords = (o: CalendarAnswer['days'][number]['off'][number], t: (k: string) => string) =>
  [o.kind === 'WEEKLY_OFF' ? t('workCalendar.weeklyOff') : o.name || t('workCalendar.holiday'), o.half ? t('workCalendar.half') : null, o.optional ? t('workCalendar.optional') : null].filter(Boolean).join(' · ');

/** The counts of a day as words, for the screen reader (every layer the answer has, also "—"). */
function useDayWords() {
  const { t, i18n } = useTranslation();
  return (answer: CalendarAnswer, date: string) => {
    const parts = answer.layers.flatMap((l) => {
      const c = cellOf(answer, date, l);
      if (!c) return [];
      return [`${t(`workCalendar.layer.${l}`)} ${c.count === null ? t('workCalendar.unknown') : formatDecimal(Number(c.count), i18n.language)}`];
    });
    const off = answer.days.find((d) => d.date === date)?.off ?? [];
    return t('workCalendar.dayA11y', {
      date: formatDay(date, i18n.language),
      parts: [...off.map((o) => offWords(o, t)), ...parts].join(', ') || t('workCalendar.nothing'),
    });
  };
}

function Month({ answer, selected, onSelect }: { answer: CalendarAnswer; selected: string | null; onSelect: (d: string) => void }) {
  const today = useOrgToday();
  const { i18n } = useTranslation();
  const theme = useTheme();
  const words = useDayWords();
  const month = answer.from.slice(0, 7);
  const weeks = monthGrid(month, answer.weekStart);
  const tone: Record<CalendarLayer, string> = {
    planned_visits: theme.primaryText, completed_visits: theme.success, pending_visits: theme.warning, tasks: theme.text, leave: theme.danger, attendance: theme.success,
  };
  return (
    <View testID="calendar-month-grid" style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row' }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {weekdayOrder(answer.weekStart).map((w) => (
          <Text key={w} numberOfLines={1} maxFontSizeMultiplier={GRID_MAX_FONT_SCALE} style={{ flex: 1, textAlign: 'center', color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{weekdayName(WEEKDAYS[w - 1]!, i18n.language)}</Text>
        ))}
      </View>
      {weeks.map((week, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 2 }}>
          {week.map((d, j) => {
            if (!d) return <View key={j} style={{ flex: 1 }} />;
            const off = answer.days.find((x) => x.date === d)?.off ?? [];
            const on = d === selected;
            const isToday = d === today;
            return (
              <Pressable
                key={d}
                testID={`calendar-day-${d}`}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityLabel={words(answer, d)}
                onPress={() => onSelect(d)}
                style={{
                  flex: 1, minHeight: TOUCH_MIN + 12, alignItems: 'center', paddingVertical: 2, borderRadius: radius.sm,
                  borderWidth: on || isToday ? 1.5 : 0, borderColor: on ? theme.primaryText : theme.border,
                  backgroundColor: on ? theme.primaryBg : off.length ? theme.neutralBg : theme.surface,
                }}
              >
                <Text numberOfLines={1} maxFontSizeMultiplier={GRID_MAX_FONT_SCALE} style={{ color: off.length ? theme.textMuted : theme.text, fontWeight: isToday ? '800' : '500', fontSize: font.sm }}>{Number(d.slice(8))}</Text>
                <Text testID={`calendar-marks-${d}`} maxFontSizeMultiplier={GRID_MAX_FONT_SCALE} style={{ fontSize: font.xs, lineHeight: font.xs + 2, textAlign: 'center' }}>
                  {answer.layers.filter((l) => marks(cellOf(answer, d, l))).map((l) => (
                    <Text key={l} style={{ color: tone[l] }}>{LAYER_MARK[l]}</Text>
                  ))}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function Legend({ answer }: { answer: CalendarAnswer }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View testID="calendar-legend" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {answer.layers.map((l) => (
        <Text key={l} style={{ color: theme.textMuted, fontSize: font.xs }}>{`${LAYER_MARK[l]} ${t(`workCalendar.short.${l}`)}`}</Text>
      ))}
    </View>
  );
}

function Omitted({ answer }: { answer: CalendarAnswer }) {
  const { t } = useTranslation();
  const names = (reason: 'MODULE' | 'OTHER') =>
    answer.omitted.filter((o) => (reason === 'MODULE' ? o.reason === 'MODULE' : o.reason !== 'MODULE')).map((o) => t(`workCalendar.layer.${o.layer}`)).join(', ');
  const access = names('OTHER');
  const module = names('MODULE');
  return (
    <>
      {access ? <Body muted testID="calendar-omitted">{t('workCalendar.omitted', { layers: access })}</Body> : null}
      {module ? <Body muted testID="calendar-omitted-module">{t('workCalendar.omittedModule', { layers: module })}</Body> : null}
    </>
  );
}

/** The chosen day: days off, then per layer the server's count (or "—" and why), the parts, and the items. */
function Day({ answer, date, person }: { answer: CalendarAnswer; date: string; person: { id: string; name: string } | null }) {
  const { t, i18n } = useTranslation();
  const hasLayers = useApp((s) => hasAnyPermission(s.bootstrap, MAP_LAYER_KEYS));
  const myId = useApp((s) => s.me?.user.id ?? null);
  const theme = useTheme();
  const off = answer.days.find((d) => d.date === date)?.off ?? [];
  const cells = CALENDAR_LAYERS.flatMap((l) => {
    const c = cellOf(answer, date, l);
    return c ? [c] : [];
  });
  const num = (v: string) => formatDecimal(Number(v), i18n.language);
  const nothing = !off.length && cells.every((c) => c.count !== null && Number(c.count) === 0);
  return (
    <View testID="calendar-day" style={{ gap: spacing.sm }}>
      <SectionLabel text={formatDay(date, i18n.language)} testID="calendar-day-title" />
      {off.map((o, i) => (
        <Body key={i} testID={`calendar-off-${i}`}>
          {offWords(o, t)}
        </Body>
      ))}
      {nothing ? <Body muted testID="calendar-day-empty">{t('insights.emptyDay')}</Body> : null}
      {cells.map((c: CalendarCell) => (
        <Card key={c.layer} testID={`calendar-cell-${c.layer}`}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Body style={{ fontWeight: '700' }}>{`${LAYER_MARK[c.layer]} ${t(`workCalendar.layer.${c.layer}`)}`}</Body>
            <Text testID={`calendar-cell-${c.layer}-count`} accessibilityLabel={c.count === null ? t('workCalendar.unknown') : undefined} style={{ color: theme.text, fontSize: font.lg, fontWeight: '800' }}>
              {c.count === null ? '—' : num(c.count)}
            </Text>
          </Row>
          {c.count === null && c.reason ? <Body muted testID={`calendar-cell-${c.layer}-reason`}>{t(`workCalendar.reason.${c.reason}`)}</Body> : null}
          {c.movedOn && Number(c.movedOn) > 0 ? <Body muted testID={`calendar-cell-${c.layer}-moved`}>{t('insights.movedOn', { count: Number(c.movedOn) })}</Body> : null}
          {c.missed && Number(c.missed) > 0 ? <Body muted testID={`calendar-cell-${c.layer}-missed`}>{t('workCalendar.missed', { count: Number(c.missed) })}</Body> : null}
          {(c.items ?? []).map((it) => {
            const more = [it.time ? formatTime(it.time, i18n.language) : null, it.stateLabel ?? null].filter(Boolean).join(' · ');
            return (
            <Pressable
              key={it.id}
              testID={`calendar-item-${it.id}`}
              accessibilityRole="button"
              accessibilityHint={t('workCalendar.open')}
              onPress={() => router.push(targetOf(it, person) as never)}
              style={{ minHeight: TOUCH_MIN, justifyContent: 'center', borderTopWidth: 1, borderTopColor: theme.border, paddingVertical: spacing.xs }}
            >
              <Text style={{ color: theme.text, fontSize: font.md }}>{it.title || t(`workCalendar.layer.${c.layer}`)}</Text>
              {more ? <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{more}</Text> : null}
            </Pressable>
            );
          })}
          {c.more ? <Body muted testID={`calendar-cell-${c.layer}-more`}>{t('workCalendar.more', { count: c.more })}</Body> : null}
        </Card>
      ))}
      {hasLayers ? (
        <Button
          testID="calendar-show-map"
          variant="secondary"
          icon="map"
          title={t('insights.layers')}
          // P3 review P5: the own calendar asks for the own places (without a person the map is the caller's whole scope)
          onPress={() => router.push({ pathname: '/(app)/layer-map', params: { date, ...(person ? { userId: person.id, name: person.name } : myId ? { userId: myId } : {}) } })}
        />
      ) : null}
    </View>
  );
}
