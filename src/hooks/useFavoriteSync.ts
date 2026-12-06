import {
  Dispatch,
  SetStateAction,
  useCallback,
  useEffect,
  useState,
} from 'react';

import {
  generateStorageKey,
  isFavorited as checkIsFavorited,
  subscribeToDataUpdates,
} from '@/lib/db.client';

export function useFavoriteSync(
  source: string | undefined | null,
  id: string | undefined | null,
  setFavorited: Dispatch<SetStateAction<boolean>>,
  onSync?: (isFav: boolean) => void,
) {
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion((value) => value + 1), []);
  const key = source && id ? generateStorageKey(source, id) : null;

  // 初始收藏状态
  useEffect(() => {
    if (!source || !id) return;
    setReadyKey(null);
    setLoading(true);
    let active = true;
    const unsubscribe = subscribeToDataUpdates('favoritesUpdated', () => {
      active = false;
    });
    (async () => {
      try {
        const fav = await checkIsFavorited(source, id);
        if (!active) return;
        setFavorited(fav);
        setReadyKey(generateStorageKey(source, id));
        onSync?.(fav);
      } catch (err) {
        console.error('检查收藏状态失败:', err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [source, id, onSync, setFavorited, version]);

  // 收藏数据变化订阅
  useEffect(() => {
    if (!source || !id) return;

    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, unknown>) => {
        const key = generateStorageKey(source, id);
        const isFav = !!favorites[key];
        setFavorited(isFav);
        setReadyKey(key);
        setLoading(false);
        onSync?.(isFav);
      },
    );

    return unsubscribe;
  }, [source, id, onSync, setFavorited]);

  return { ready: key !== null && readyKey === key, loading, retry };
}
