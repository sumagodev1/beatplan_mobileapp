import { useEffect, useState } from 'react';
import { repos, useApp } from '../core/app';
import { isBeatAssignedOn } from '../core/beats';

const LIMIT = 5;
const WAIT_MS = 250;

/** §11.9.7: an own plan takes only {{customers}} assigned to me or on one of my beats that day, not my team's. */
async function searchOwn(needle: string, excludeIds: readonly string[], userId: string, date: string | null) {
  const beats = date ? (await repos.beats.list()).filter((b) => isBeatAssignedOn(b, date)) : [];
  return repos.customers.search(needle, LIMIT, excludeIds, { userId, beatIds: beats.flatMap((b) => b.customers.map((c) => c.customerId)) });
}

/** Debounced search in my {{customers}} on this phone for a plan on `date` (never the whole table in memory). */
export function useCustomerSearch(excludeIds: readonly string[], date: string | null) {
  const me = useApp((s) => s.bootstrap?.user.id ?? '');
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ needle: string; rows: { id: string; name: string }[] }>({ needle: '', rows: [] });
  const needle = text.trim();
  const exclude = excludeIds.join(',');
  useEffect(() => {
    if (!needle) return;
    let live = true;
    const done = (rows: { id: string; name: string }[]) => live && setResult({ needle, rows });
    const timer = setTimeout(() => void searchOwn(needle, exclude ? exclude.split(',') : [], me, date).then(done, () => done([])), WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [needle, exclude, me, date]);
  const current = needle !== '' && result.needle === needle;
  return { text, setText, found: current ? result.rows : [], none: current && !result.rows.length };
}
