import { useCallback, useEffect, useState } from 'react';
import { NAV_ITEMS, type NavTab } from '../types/navigation';

function parseHashToTab(hash: string): NavTab {
  const clean = hash.replace(/^#\/?/, '').split('?')[0].toLowerCase();
  const match = NAV_ITEMS.find(
    (item) => item.hash.replace(/^#\/?/, '').toLowerCase() === clean || item.id === clean,
  );
  if (match) return match.id;
  if (clean === 'ciclo' || clean === 'cycle') return 'cycle';
  if (clean === 'revisoes' || clean === 'reviews') return 'reviews';
  return 'dashboard';
}

export function useHashRoute(): [NavTab, (tab: NavTab) => void] {
  const [tab, setTab] = useState<NavTab>(() =>
    typeof window !== 'undefined' ? parseHashToTab(window.location.hash) : 'dashboard',
  );

  useEffect(() => {
    const onHashChange = () => {
      setTab(parseHashToTab(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((nextTab: NavTab) => {
    const item = NAV_ITEMS.find((n) => n.id === nextTab);
    if (item && typeof window !== 'undefined') {
      if (window.location.hash !== item.hash) {
        window.location.hash = item.hash;
      }
    }
    setTab(nextTab);
  }, []);

  return [tab, navigate];
}
