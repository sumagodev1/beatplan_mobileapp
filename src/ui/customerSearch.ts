import { useEffect, useState } from 'react';
import { repos } from '../core/app';

const LIMIT = 5;
const WAIT_MS = 250;

/** Debounced search in the {{customers}} on this phone (never the whole table in memory). */
export function useCustomerSearch(excludeIds: readonly string[]) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ needle: string; rows: { id: string; name: string }[] }>({ needle: '', rows: [] });
  const needle = text.trim();
  const exclude = excludeIds.join(',');
  useEffect(() => {
    if (!needle) return;
    let live = true;
    const done = (rows: { id: string; name: string }[]) => live && setResult({ needle, rows });
    const timer = setTimeout(() => void repos.customers.search(needle, LIMIT, exclude ? exclude.split(',') : []).then(done, () => done([])), WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [needle, exclude]);
  const current = needle !== '' && result.needle === needle;
  return { text, setText, found: current ? result.rows : [], none: current && !result.rows.length };
}
