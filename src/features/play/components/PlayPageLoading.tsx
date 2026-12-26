'use client';

import { ArrowLeftRight, MessageSquare, Star } from 'lucide-react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';

import { PlayerPageLayout } from '@/components/PlayerPageLayout';
import {
  PlayerPanelContent,
  PlayerPanelTabBar,
} from '@/components/PlayerPanelTabBar';
import PlayerStateOverlay from '@/components/PlayerStateOverlay';
import { useRuntimeConfig } from '@/components/RuntimeConfigProvider';
import Spinner from '@/components/Spinner';
import { InfoTabLoading } from '@/features/play/components/EpisodeSelector/InfoTabLoading';
import {
  DESKTOP_DETAIL_SCROLL_CLASS,
  DESKTOP_PANEL_CLASS,
  EPISODE_SELECTOR_ROOT_CLASS,
  MOBILE_ACTION_BUTTON_CLASS,
  MOBILE_ACTION_ROW_CLASS,
  MOBILE_ICON_BUTTON_CLASS,
  MOBILE_INFO_SURFACE_CLASS,
  MOBILE_PANEL_CLASS,
} from '@/features/play/components/EpisodeSelector/layout';
import { useVerticalImmersive } from '@/features/play/hooks/useVerticalImmersive';
import {
  hasStartupSource,
  readPlayTarget,
} from '@/features/play/lib/playStartup';
import {
  INITIAL_LOAD_SPEED_TEXT,
  VIDEO_LOADING_STAGE_CONFIG,
} from '@/features/play/lib/videoLoadingStage';
import { SeasonPanelDecor } from '@/features/season-skin/components/SeasonDecor';

// 只依赖轻量模块：点击入口后立即提交导航并显示，播放器与选集面板的代码在后台继续加载
function PlayPanelLoading() {
  const { ENABLE_DANMAKU: danmakuEnabled } = useRuntimeConfig();
  const desktopTabs = [
    { key: 'main', label: '详情' },
    { key: 'sources', label: '换源' },
    ...(danmakuEnabled ? [{ key: 'danmaku', label: '弹幕' }] : []),
    { key: 'reviews', label: '评价' },
  ];
  const mobileActions = [
    { label: '换源', icon: ArrowLeftRight },
    ...(danmakuEnabled ? [{ label: '弹幕', icon: MessageSquare }] : []),
    { label: '评价', icon: Star },
  ];

  return (
    <div className={EPISODE_SELECTOR_ROOT_CLASS}>
      <div className={MOBILE_PANEL_CLASS}>
        <div className={MOBILE_ACTION_ROW_CLASS}>
          <button
            type='button'
            aria-label='正在读取收藏状态'
            disabled
            aria-busy
            className={MOBILE_ICON_BUTTON_CLASS}
          >
            <Spinner className='h-4 w-4' />
          </button>
          {mobileActions.map(({ label, icon: Icon }) => (
            <button
              key={label}
              type='button'
              disabled
              className={MOBILE_ACTION_BUTTON_CLASS}
            >
              <Icon className='h-3.5 w-3.5' />
              {label}
            </button>
          ))}
        </div>
        <div className={MOBILE_INFO_SURFACE_CLASS}>
          <InfoTabLoading layout='mobile' />
        </div>
      </div>

      <div className={DESKTOP_PANEL_CLASS}>
        <SeasonPanelDecor />
        <PlayerPanelTabBar tabs={desktopTabs} active='main' onChange={noop} />
        <PlayerPanelContent>
          <div className={DESKTOP_DETAIL_SCROLL_CLASS}>
            <InfoTabLoading layout='desktop' />
          </div>
        </PlayerPanelContent>
      </div>
    </div>
  );
}

function noop() {}

function PlayerShellLoading({
  title,
  source,
  id,
  portraitHint,
  searching,
}: {
  title: string;
  source: string;
  id: string;
  portraitHint: boolean;
  searching: boolean;
}) {
  const artRef = useRef<HTMLDivElement | null>(null);
  const [isPanelCollapsed, setIsPanelCollapsed] = useState(false);
  // 与播放页同一判定：竖持打开竖版作品时外壳直接是全屏竖屏，不先闪普通布局
  const { immersive, exitManually } = useVerticalImmersive({
    artRef,
    source,
    id,
    title,
    detail: null,
    portraitHint,
  });

  return (
    <PlayerPageLayout
      activePath='/play'
      title={title}
      titleFallback='影片标题'
      isPanelCollapsed={isPanelCollapsed}
      onTogglePanel={() => setIsPanelCollapsed((collapsed) => !collapsed)}
      artRef={artRef}
      mobilePanelAlwaysVisible
      immersive={immersive}
      onSwitchToNormal={exitManually}
      playerOverlay={
        <PlayerStateOverlay
          loading
          animateEnter={false}
          zClassName='z-[500]'
          title={
            searching
              ? '正在搜索播放源...'
              : VIDEO_LOADING_STAGE_CONFIG.initing.title
          }
          message={searching ? undefined : INITIAL_LOAD_SPEED_TEXT}
        />
      }
      rightPanel={
        <fieldset
          disabled
          className='contents [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-50'
        >
          <PlayPanelLoading />
        </fieldset>
      }
    />
  );
}

// 所有入口从首帧起使用播放器外壳，选源与媒体加载在同一位置连续反馈。
export default function PlayPageLoading() {
  const searchParams = useSearchParams();
  const pathname = usePathname();

  return (
    <PlayerShellLoading
      searching={!hasStartupSource(searchParams, pathname)}
      title={searchParams.get('title') || ''}
      {...readPlayTarget(searchParams, pathname)}
      portraitHint={searchParams.get('portrait') === '1'}
    />
  );
}
