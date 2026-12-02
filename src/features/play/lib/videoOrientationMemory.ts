import { readStorage, writeStorage } from '@/lib/browser-storage';

export type VideoOrientation = 'portrait' | 'landscape';

// 按 source+id 只记住作品实测画面方向，播放页据此在视频元数据到达前决定是否直接以竖屏呈现。
const STORAGE_KEY = 'icetv-video-orientation';
const MAX_ENTRIES = 300;

type StoredEntry = { o: 'p' | 'l'; measured?: 1 };
type StoredMap = Record<string, StoredEntry>;

function buildKey(source: string, id: string): string {
  return `${source}+${id}`;
}

function readMap(): StoredMap {
  const raw = readStorage(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StoredMap)
      : {};
  } catch {
    return {};
  }
}

function writeMap(map: StoredMap): void {
  // 对象键按插入顺序遍历，重写时先删再插使最近写入排在末尾，超限时淘汰最早的
  const keys = Object.keys(map);
  const trimmed =
    keys.length > MAX_ENTRIES
      ? Object.fromEntries(
          keys.slice(keys.length - MAX_ENTRIES).map((key) => [key, map[key]]),
        )
      : map;
  writeStorage(STORAGE_KEY, JSON.stringify(trimmed));
}

function toOrientation(
  entry: StoredEntry | undefined,
): VideoOrientation | null {
  if (entry?.measured !== 1) return null;
  if (entry.o === 'p') return 'portrait';
  if (entry.o === 'l') return 'landscape';
  return null;
}

export function readVideoOrientation(
  source: string,
  id: string,
): VideoOrientation | null {
  if (typeof window === 'undefined' || !source || !id) return null;
  return toOrientation(readMap()[buildKey(source, id)]);
}

/** 记录实测方向 */
export function rememberVideoOrientation(
  source: string,
  id: string,
  orientation: VideoOrientation,
): void {
  if (typeof window === 'undefined' || !source || !id) return;
  const key = buildKey(source, id);
  const map = readMap();
  const o = orientation === 'portrait' ? 'p' : 'l';
  if (map[key]?.o === o && map[key]?.measured) return;
  delete map[key];
  map[key] = { o, measured: 1 };
  writeMap(map);
}
