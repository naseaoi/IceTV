import { useRouter, useSearchParams } from 'next/navigation';
import {
  Dispatch,
  MutableRefObject,
  SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  groupLiveChannels,
  liveChannelGroupKey,
  liveGroupFavoriteId,
  liveGroupStoredKeys,
  sortLiveLines,
} from '@/features/live/lib/liveChannelGroups';
import { parseCustomTimeFormat } from '@/features/live/lib/time';
import type {
  EpgData,
  EpgProgram,
  LiveChannel,
  LivePanelTab,
  LiveSource,
} from '@/features/live/types';
import { scrollToVerticalCenter } from '@/hooks/useVerticalScrollEdgeFade';
import { readLiveLineResults } from '@/lib/live-line-results';
import { readLastLiveChannel } from '@/lib/local-preferences';
import {
  DisplayableError,
  getErrorMessage,
  isAbortError,
} from '@/lib/user-facing-error';

// ----- EPG 数据清洗 -----

/** 去除重叠节目、只保留今日节目、重叠时保留较短节目 */
function cleanEpgData(programs: EpgProgram[]): EpgProgram[] {
  if (!programs || programs.length === 0) return programs;

  const today = new Date();
  const todayStart = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const todayEnd = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + 1,
  );
  const todayStartMs = todayStart.getTime();
  const todayEndMs = todayEnd.getTime();

  // 过滤今日节目
  const timedPrograms = programs.map((program) => {
    const programStart = parseCustomTimeFormat(program.start);
    const programEnd = parseCustomTimeFormat(program.end);

    return {
      program,
      startMs: programStart.getTime(),
      endMs: programEnd.getTime(),
      startDateMs: new Date(
        programStart.getFullYear(),
        programStart.getMonth(),
        programStart.getDate(),
      ).getTime(),
      endDateMs: new Date(
        programEnd.getFullYear(),
        programEnd.getMonth(),
        programEnd.getDate(),
      ).getTime(),
    };
  });

  const todayPrograms = timedPrograms.filter((program) => {
    return (
      (program.startDateMs >= todayStartMs &&
        program.startDateMs < todayEndMs) ||
      (program.endDateMs >= todayStartMs && program.endDateMs < todayEndMs) ||
      (program.startDateMs < todayStartMs && program.endDateMs >= todayEndMs)
    );
  });

  // 按开始时间排序
  const sortedPrograms = [...todayPrograms].sort(
    (a, b) => a.startMs - b.startMs,
  );

  const cleanedPrograms: typeof sortedPrograms = [];

  for (let i = 0; i < sortedPrograms.length; i++) {
    const currentProgram = sortedPrograms[i];
    const existingProgram = cleanedPrograms[cleanedPrograms.length - 1];
    if (!existingProgram) {
      cleanedPrograms.push(currentProgram);
      continue;
    }

    const hasOverlap =
      (currentProgram.startMs >= existingProgram.startMs &&
        currentProgram.startMs < existingProgram.endMs) ||
      (currentProgram.endMs > existingProgram.startMs &&
        currentProgram.endMs <= existingProgram.endMs) ||
      (currentProgram.startMs <= existingProgram.startMs &&
        currentProgram.endMs >= existingProgram.endMs);

    if (!hasOverlap) {
      cleanedPrograms.push(currentProgram);
    } else {
      const currentDuration = currentProgram.endMs - currentProgram.startMs;
      const existingDuration = existingProgram.endMs - existingProgram.startMs;
      if (currentDuration < existingDuration) {
        cleanedPrograms[cleanedPrograms.length - 1] = currentProgram;
      }
    }
  }

  return cleanedPrograms.map((program) => program.program);
}

// ----- Hook 参数接口 -----
interface UseLiveSourcesParams {
  cleanupPlayer: () => void;
  channelListRef: MutableRefObject<HTMLDivElement | null>;
  groupContainerRef: MutableRefObject<HTMLDivElement | null>;
}

// ----- Hook 返回接口 -----
interface UseLiveSourcesReturn {
  loading: boolean;
  loadingStage: 'loading' | 'fetching' | 'ready';
  loadingMessage: string;
  loadingProgress: number;
  error: string | null;
  liveSources: LiveSource[];
  currentSource: LiveSource | null;
  currentSourceRef: MutableRefObject<LiveSource | null>;
  currentChannels: LiveChannel[];
  currentChannel: LiveChannel | null;
  currentChannelRef: MutableRefObject<LiveChannel | null>;
  videoUrl: string;
  isVideoLoading: boolean;
  setIsVideoLoading: Dispatch<SetStateAction<boolean>>;
  unsupportedType: string | null;
  setUnsupportedType: Dispatch<SetStateAction<string | null>>;
  isSwitchingSource: boolean;
  groupedChannels: Record<string, LiveChannel[]>;
  selectedGroup: string;
  setSelectedGroup: Dispatch<SetStateAction<string>>;
  activeTab: LivePanelTab;
  setActiveTab: Dispatch<SetStateAction<LivePanelTab>>;
  isChannelListCollapsed: boolean;
  setIsChannelListCollapsed: Dispatch<SetStateAction<boolean>>;
  filteredChannels: LiveChannel[];
  epgData: EpgData | null;
  isEpgLoading: boolean;
  epgError: string | null;
  retryEpg: () => void;
  handleSourceChange: (source: LiveSource) => Promise<void>;
  handleChannelChange: (channel: LiveChannel) => Promise<void>;
  handleGroupChange: (group: string) => void;
  scrollToChannel: (channel: LiveChannel) => void;
  router: ReturnType<typeof useRouter>;
}

export function useLiveSources({
  cleanupPlayer,
  channelListRef,
}: UseLiveSourcesParams): UseLiveSourcesReturn {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [initialSearchParamsString] = useState(() => searchParams.toString());

  // ----- State -----
  const [loading, setLoading] = useState(true);
  const [loadingStage, setLoadingStage] = useState<
    'loading' | 'fetching' | 'ready'
  >('loading');
  const [loadingMessage, setLoadingMessage] = useState('加载直播源');
  const [error, setError] = useState<string | null>(null);

  const [liveSources, setLiveSources] = useState<LiveSource[]>([]);
  const [currentSource, setCurrentSource] = useState<LiveSource | null>(null);
  const currentSourceRef = useRef<LiveSource | null>(null);
  useEffect(() => {
    currentSourceRef.current = currentSource;
  }, [currentSource]);

  const [currentChannels, setCurrentChannels] = useState<LiveChannel[]>([]);
  const [currentChannel, setCurrentChannel] = useState<LiveChannel | null>(
    null,
  );
  const currentChannelRef = useRef<LiveChannel | null>(null);
  useEffect(() => {
    currentChannelRef.current = currentChannel;
  }, [currentChannel]);

  const [lastChannel] = useState(readLastLiveChannel);
  const [needLoadSource] = useState(
    searchParams.get('source') ||
      (!searchParams.get('id') ? lastChannel?.sourceKey : null),
  );
  const [needLoadChannel] = useState(searchParams.get('id'));

  const [videoUrl, setVideoUrl] = useState('');
  const [isVideoLoading, setIsVideoLoading] = useState(false);
  const [unsupportedType, setUnsupportedType] = useState<string | null>(null);
  const switchingRef = useRef(false);
  const [isSwitchingSource, setIsSwitchingSource] = useState(false);

  const [groupedChannels, setGroupedChannels] = useState<
    Record<string, LiveChannel[]>
  >({});
  const [selectedGroup, setSelectedGroup] = useState<string>('');
  const [activeTab, setActiveTab] = useState<LivePanelTab>('channels');
  const [isChannelListCollapsed, setIsChannelListCollapsed] = useState(false);
  const [filteredChannels, setFilteredChannels] = useState<LiveChannel[]>([]);

  const [epgError, setEpgError] = useState<string | null>(null);
  const [epgData, setEpgData] = useState<EpgData | null>(null);
  const [isEpgLoading, setIsEpgLoading] = useState(false);
  const epgRequestIdRef = useRef(0);
  const epgTargetRef = useRef('');

  // ----- 滚动到频道 -----
  const scrollToChannel = (channel: LiveChannel) => {
    if (!channelListRef.current) return;
    const targetElement = Array.from(
      channelListRef.current.querySelectorAll<HTMLElement>(
        '[data-channel-group]',
      ),
    ).find(
      (row) => row.dataset.channelGroup === liveChannelGroupKey(channel.name),
    );
    if (targetElement) {
      scrollToVerticalCenter(channelListRef.current, targetElement);
    }
  };

  // ----- 获取频道列表 -----
  const fetchChannels = async (source: LiveSource) => {
    try {
      setIsVideoLoading(true);

      const response = await fetch(`/api/live/channels?source=${source.key}`);
      if (!response.ok) {
        if (response.status === 401) {
          throw new DisplayableError('请先登录后再观看直播');
        }
        throw new DisplayableError('获取频道列表失败');
      }

      const result = await response.json();
      if (!result.success)
        throw new DisplayableError(result.error || '获取频道列表失败');

      const channelsData = result.data;
      if (!channelsData || channelsData.length === 0) {
        setCurrentChannels([]);
        setCurrentChannel(null);
        currentChannelRef.current = null;
        setVideoUrl('');
        setGroupedChannels({});
        setFilteredChannels([]);
        setLiveSources((prev) =>
          prev.map((s) =>
            s.key === source.key ? { ...s, channelNumber: 0 } : s,
          ),
        );
        setIsVideoLoading(false);
        return;
      }

      const channels: LiveChannel[] = channelsData.map((channel: any) => ({
        id: channel.id,
        lineId: channel.lineId || '',
        health: channel.health,
        tvgId: channel.tvgId || channel.name,
        name: channel.name,
        logo: channel.logo,
        group: channel.group || '其他',
        url: channel.url,
      }));

      setCurrentChannels(channels);
      setLiveSources((prev) =>
        prev.map((s) =>
          s.key === source.key ? { ...s, channelNumber: channels.length } : s,
        ),
      );

      const groups = groupLiveChannels(channels);
      const requestedGroup = needLoadChannel
        ? groups.find(
            (group) =>
              group.lines.some((line) => line.id === needLoadChannel) ||
              liveGroupStoredKeys(group).some(
                (key) => liveGroupFavoriteId(key).slice(5) === needLoadChannel,
              ),
          )
        : source.key === lastChannel?.sourceKey
          ? groups.find((group) =>
              liveGroupStoredKeys(group).includes(lastChannel.groupKey),
            )
          : undefined;
      const selectedChannel = sortLiveLines(
        (requestedGroup || groups[0]).lines,
        readLiveLineResults(),
      )[0];
      setCurrentChannel(selectedChannel);
      currentChannelRef.current = selectedChannel;
      setVideoUrl(selectedChannel.url);

      // 按分组组织频道
      const grouped = channels.reduce<Record<string, LiveChannel[]>>(
        (acc, channel) => {
          const group = channel.group || '其他';
          if (!acc[group]) acc[group] = [];
          acc[group].push(channel);
          return acc;
        },
        {},
      );

      setGroupedChannels(grouped);

      // 确定目标分组
      const targetGroup = (requestedGroup || groups[0]).group || '其他';
      setSelectedGroup(targetGroup);

      setFilteredChannels(targetGroup ? grouped[targetGroup] : channels);

      if (targetGroup) {
        setActiveTab('channels');
        setTimeout(() => scrollToChannel(selectedChannel), 100);
      }

      if (selectedChannel) {
        void loadChannelEpg(selectedChannel, source);
      }

      setIsVideoLoading(false);
    } catch (err) {
      if (!isAbortError(err)) setError(getErrorMessage(err, '加载失败'));
      setIsVideoLoading(false);
    }
  };

  const fetchChannelsRef =
    useRef<(source: LiveSource) => Promise<void>>(fetchChannels);
  fetchChannelsRef.current = fetchChannels;

  const fetchLiveSources = useCallback(async () => {
    try {
      setLoadingStage('fetching');
      setLoadingMessage('获取直播源');

      const response = await fetch('/api/live/sources');
      if (!response.ok) throw new DisplayableError('获取直播源失败');

      const result = await response.json();
      if (!result.success)
        throw new DisplayableError(result.error || '获取直播源失败');

      const sources: LiveSource[] = result.data;
      setLiveSources(sources);

      if (sources.length > 0) {
        const firstSource = sources[0];
        if (needLoadSource) {
          const foundSource = sources.find((s) => s.key === needLoadSource);
          if (foundSource) {
            setCurrentSource(foundSource);
            await fetchChannelsRef.current(foundSource);
          } else {
            setCurrentSource(firstSource);
            await fetchChannelsRef.current(firstSource);
          }
        } else {
          setCurrentSource(firstSource);
          await fetchChannelsRef.current(firstSource);
        }
      }

      setLoadingStage('ready');
      setLoadingMessage('准备就绪');
      setLoading(false);
    } catch (err) {
      if (!isAbortError(err)) setError(getErrorMessage(err, '加载失败'));
      setLoading(false);
    } finally {
      const newSearchParams = new URLSearchParams(initialSearchParamsString);
      newSearchParams.delete('source');
      newSearchParams.delete('id');
      const newUrl = newSearchParams.toString()
        ? `?${newSearchParams.toString()}`
        : window.location.pathname;
      window.history.replaceState(null, '', newUrl);
    }
  }, [initialSearchParamsString, needLoadSource]);

  // ----- 切换直播源 -----
  const handleSourceChange = async (source: LiveSource) => {
    if (switchingRef.current) return;
    switchingRef.current = true;
    epgRequestIdRef.current += 1;
    setError(null);
    try {
      setIsSwitchingSource(true);
      cleanupPlayer();
      setUnsupportedType(null);
      setEpgData(null);
      setCurrentSource(source);
      await fetchChannels(source);
    } catch (err) {
      console.error('切换直播源失败:', err);
    } finally {
      switchingRef.current = false;
      setIsSwitchingSource(false);
      setActiveTab('channels');
    }
  };

  // ----- 切换频道 -----
  const loadChannelEpg = async (
    channel: LiveChannel,
    source: LiveSource | null,
  ) => {
    const requestId = epgRequestIdRef.current + 1;
    epgRequestIdRef.current = requestId;
    setEpgError(null);
    const target = `${source?.key}:${channel.id}`;
    if (epgTargetRef.current !== target) setEpgData(null);
    epgTargetRef.current = target;

    if (!channel.tvgId || !source) {
      setEpgData(null);
      setIsEpgLoading(false);
      return;
    }

    try {
      setIsEpgLoading(true);
      const response = await fetch(
        `/api/live/epg?source=${source.key}&tvgId=${channel.tvgId}`,
      );
      if (epgRequestIdRef.current !== requestId) return;
      if (!response.ok) throw new DisplayableError('节目单加载失败');

      const result = await response.json();
      if (epgRequestIdRef.current !== requestId) return;
      if (!result.success) throw new DisplayableError('节目单加载失败');
      if (result.success) {
        setEpgData({
          ...result.data,
          programs: cleanEpgData(result.data.programs),
        });
      }
    } catch (error) {
      if (epgRequestIdRef.current === requestId) {
        if (!isAbortError(error))
          setEpgError(getErrorMessage(error, '加载失败'));
      }
    } finally {
      if (epgRequestIdRef.current === requestId) {
        setIsEpgLoading(false);
      }
    }
  };

  const handleChannelChange = async (channel: LiveChannel) => {
    // 点当前频道直接忽略：频道与地址不变时加载 effect 不会重跑，清理掉的播放器不会重建
    if (switchingRef.current || channel.id === currentChannel?.id) return;

    cleanupPlayer();
    setUnsupportedType(null);
    setCurrentChannel(channel);
    currentChannelRef.current = channel;
    setVideoUrl(channel.url);

    setTimeout(() => scrollToChannel(channel), 100);
    void loadChannelEpg(channel, currentSource);
  };

  const handleGroupChange = (group: string) => {
    if (isSwitchingSource) return;
    setSelectedGroup(group);
    const filtered = currentChannels.filter((ch) => ch.group === group);
    setFilteredChannels(filtered);

    if (currentChannel && filtered.some((ch) => ch.id === currentChannel.id)) {
      setTimeout(() => scrollToChannel(currentChannel), 100);
    } else if (channelListRef.current) {
      channelListRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    fetchLiveSources();
  }, [fetchLiveSources]);

  const loadingStageOrder = ['loading', 'fetching', 'ready'];
  const loadingStageIndex = loadingStageOrder.indexOf(loadingStage);
  const loadingProgress =
    ((loadingStageIndex + 1) / loadingStageOrder.length) * 100;

  return {
    loading,
    loadingStage,
    loadingMessage,
    loadingProgress,
    error,
    liveSources,
    currentSource,
    currentSourceRef,
    currentChannels,
    currentChannel,
    currentChannelRef,
    videoUrl,
    isVideoLoading,
    setIsVideoLoading,
    unsupportedType,
    setUnsupportedType,
    isSwitchingSource,
    groupedChannels,
    selectedGroup,
    setSelectedGroup,
    activeTab,
    setActiveTab,
    isChannelListCollapsed,
    setIsChannelListCollapsed,
    filteredChannels,
    epgData,
    epgError,
    retryEpg: () => {
      if (currentChannel) void loadChannelEpg(currentChannel, currentSource);
    },
    isEpgLoading,
    handleSourceChange,
    handleChannelChange,
    handleGroupChange,
    scrollToChannel,
    router,
  };
}
