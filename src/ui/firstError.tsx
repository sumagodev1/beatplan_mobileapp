/**
 * Phase 11 (emulator round on 230ef76): Submit seemed to do nothing when the refused field lay out of sight. Fields that
 * show an error note themselves here (TextField, Choice, every field of FormRenderer); after a refused submit the screen
 * scrolls to the topmost one and names it beside the button.
 *
 *   const first = useFirstError();
 *   if (!valid) { setErrors(…); first.show(); return; }
 *   <Screen firstError={first} footer={…}>
 */
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { AccessibilityInfo, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { measureWindowY } from './keyboard';
import { font, spacing, useTheme } from './theme';

type HostView = ComponentRef<typeof View>;
/** `plain`: the label is a whole message (from the server), shown and said as it is. */
type Anchor = { label: string; plain: boolean; view: () => HostView | null };
type Registry = (id: string, anchor: Anchor | null) => void;
/** Brings the window position `y` to the top of the screen's scroll view (Screen passes it in). */
type Scroll = (y: number) => void;
export type FirstError = { show: (otherwise?: () => void) => void; label: string | null; plain: boolean; register: Registry; scrollWith: (scroll: Scroll | null) => void };

/** After the errors are drawn (as the screens' own scrolling). */
const DRAWN_MS = 80;
const MEASURED_MS = 100;

const Context = createContext<Registry | null>(null);
export function FirstErrorProvider({ first, children }: { first: FirstError | undefined; children: ReactNode }) {
  return <Context.Provider value={first?.register ?? null}>{children}</Context.Provider>;
}

export function useFirstError(): FirstError {
  const anchors = useRef(new Map<string, Anchor>());
  const scroller = useRef<Scroll | null>(null);
  const scrollWith = useCallback((scroll: Scroll | null) => {
    scroller.current = scroll;
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [named, setNamed] = useState<{ id: string; label: string; plain: boolean } | null>(null);
  const { t } = useTranslation();
  const words = useRef(t);
  useEffect(() => {
    words.current = t;
  });
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const register: Registry = useCallback((id, anchor) => {
    if (anchor) anchors.current.set(id, anchor);
    else {
      anchors.current.delete(id);
      setNamed((n) => (n?.id === id ? null : n)); // corrected
    }
  }, []);
  /** `otherwise`: what to do when no field shows an error (or it cannot be found on the screen). */
  const show = useCallback((otherwise?: () => void) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const all = [...anchors.current];
      if (!all.length) {
        setNamed(null);
        otherwise?.();
        return;
      }
      const found: { id: string; label: string; plain: boolean; y: number }[] = [];
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        const top = [...found].sort((a, b) => a.y - b.y)[0];
        const pick = top ?? { id: all[0]![0], label: all[0]![1].label, plain: all[0]![1].plain };
        setNamed({ id: pick.id, label: pick.label, plain: pick.plain });
        // said each time, also for the same field again (a live region is Android only and silent without a change)
        AccessibilityInfo.announceForAccessibility(pick.plain ? pick.label : words.current('forms.firstError', { field: pick.label }));
        if (top && scroller.current) scroller.current(top.y);
        else otherwise?.();
      };
      timer.current = setTimeout(done, MEASURED_MS);
      for (const [id, a] of all) {
        const view = a.view() as unknown as { measureInWindow?: (cb: (x: number, y: number) => void) => void } | null;
        view?.measureInWindow?.((_x, y) => {
          if (Number.isFinite(y)) found.push({ id, label: a.label, plain: a.plain, y });
          if (found.length === all.length) done();
        });
      }
    }, DRAWN_MS);
  }, []);
  return useMemo(() => ({ show, label: named?.label ?? null, plain: named?.plain ?? false, register, scrollWith }), [show, named, register, scrollWith]);
}

/** For the outermost view of a field: noted while the field shows an error. */
export function useErrorAnchor(label: string, error: boolean, plain = false) {
  const register = useContext(Context);
  const id = useId();
  const view = useRef<HostView>(null);
  const text = label.replace(/\s*\*$/, '');
  useEffect(() => {
    if (!register || !error) return;
    register(id, { label: text, plain, view: () => view.current });
    return () => register(id, null);
  }, [register, id, text, error, plain]);
  return view;
}

/** A field made of several parts: noted as one (its parts are not noted themselves). `plain`: `label` is a whole message. */
export function ErrorAnchor({ label, error, plain, children }: { label: string; error: boolean; plain?: boolean; children: ReactNode }) {
  const view = useErrorAnchor(label, error, plain);
  return (
    <View ref={view} collapsable={false}>
      <Context.Provider value={null}>{children}</Context.Provider>
    </View>
  );
}

export function FirstErrorLine({ first, testID }: { first: FirstError; testID?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (!first.label) return null;
  return (
    <Text testID={testID} accessibilityRole="alert" style={{ color: theme.danger, fontSize: font.sm, paddingHorizontal: spacing.xs }}>
      {first.plain ? first.label : t('forms.firstError', { field: first.label })}
    </Text>
  );
}

/** Screen's part: how to bring a window position to the top of its scroll view. */
export function useFirstErrorScroll(first: FirstError | undefined, scrollView: { current: { scrollTo: (o: { y: number; animated: boolean }) => void } | null }) {
  const offset = useRef(0);
  const scrollWith = first?.scrollWith;
  useEffect(() => {
    if (!scrollWith) return;
    scrollWith((y) => measureWindowY(scrollView.current as never, (top) => scrollView.current?.scrollTo({ y: Math.max(0, offset.current + y - top - spacing.md), animated: true })));
    return () => scrollWith(null);
  }, [scrollWith, scrollView]);
  const onScroll = useCallback((e: { nativeEvent: { contentOffset: { y: number } } }) => {
    offset.current = e.nativeEvent.contentOffset.y;
  }, []);
  return first ? { onScroll, scrollEventThrottle: 32 } : null;
}
