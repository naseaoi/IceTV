'use client';

import { useCallback, useEffect, useId, useState } from 'react';

import { OptionSwitchRow } from '@/components/OptionSwitchRow';
import { SectionTitle } from '@/features/play/components/EpisodeSelector/SectionTitle';
import type { PlayerWithPlugins } from '@/features/play/lib/danmaku/attach';
import {
  type DanmakuDisplaySettingsState,
  applyDanmakuDisplayConfig,
  buildDanmakuFontSizeConfig,
  buildDanmakuMarginConfig,
  buildDanmakuOpacityConfig,
  buildDanmakuSpeedConfig,
  DANMAKU_MODE_OPTIONS,
  readDanmakuDisplaySettings,
  readDanmakuDisplaySettingsFromPlayer,
  subscribeDanmakuConfig,
  toggleDanmakuMode,
} from '@/features/play/lib/danmaku/display-settings';

interface DanmakuDisplaySettingsProps {
  player: PlayerWithPlugins | null | undefined;
}

const SEGMENT_GROUP_CLASS =
  'flex items-center gap-0.5 rounded-lg bg-gray-900/[0.05] p-0.5 dark:bg-white/[0.06]';

const SEGMENT_ACTIVE_CLASS =
  'bg-white text-brand-600 shadow-sm dark:bg-white/[0.14] dark:text-brand-400';

const SEGMENT_IDLE_CLASS =
  'text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white';

const RANGE_INPUT_CLASS =
  'absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none border-0 bg-transparent p-0 focus:outline-none focus:ring-0 [&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:-mt-[7px] [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-brand-500 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm dark:[&::-webkit-slider-thumb]:border-brand-400 [&::-moz-range-track]:h-1.5 [&::-moz-range-track]:border-0 [&::-moz-range-track]:bg-transparent [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-brand-500 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-sm dark:[&::-moz-range-thumb]:border-brand-400 focus-visible:[&::-webkit-slider-thumb]:ring-2 focus-visible:[&::-webkit-slider-thumb]:ring-brand-500/40 focus-visible:[&::-moz-range-thumb]:ring-2 focus-visible:[&::-moz-range-thumb]:ring-brand-500/40';

function DisplayRangeRow({
  label,
  min,
  max,
  value,
  valueText,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  value: number;
  valueText: string;
  onChange: (value: number) => void;
}) {
  const inputId = useId();
  const ratio = max > min ? (value - min) / (max - min) : 0;
  const fillPercent = `${Math.min(100, Math.max(0, ratio * 100))}%`;

  return (
    <div className='flex flex-col gap-1.5 px-3 py-2.5'>
      <div className='flex items-center justify-between gap-3'>
        <label
          htmlFor={inputId}
          className='text-[13px] text-gray-700 dark:text-gray-200'
        >
          {label}
        </label>
        <span className='text-xs font-semibold tabular-nums text-gray-500 dark:text-gray-400'>
          {valueText}
        </span>
      </div>
      <div className='relative flex h-8 items-center'>
        <div
          aria-hidden='true'
          className='pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-gray-900/[0.1] dark:bg-white/[0.12]'
        >
          <div
            className='h-full rounded-full bg-brand-500 dark:bg-brand-400'
            style={{ width: fillPercent }}
          />
        </div>
        <input
          id={inputId}
          type='range'
          min={min}
          max={max}
          step={1}
          value={value}
          aria-valuetext={valueText}
          onChange={(event) => onChange(Number(event.target.value))}
          className={RANGE_INPUT_CLASS}
        />
      </div>
    </div>
  );
}

export function DanmakuDisplaySettings({
  player,
}: DanmakuDisplaySettingsProps) {
  const modeLabelId = useId();
  const marginLabelId = useId();
  const speedLabelId = useId();

  const [settings, setSettings] = useState<DanmakuDisplaySettingsState | null>(
    () => readDanmakuDisplaySettingsFromPlayer(player),
  );

  useEffect(() => {
    setSettings(readDanmakuDisplaySettingsFromPlayer(player));
    return subscribeDanmakuConfig(player, (option) => {
      setSettings(readDanmakuDisplaySettings(option));
    });
  }, [player]);

  const updateConfig = useCallback(
    (patch: Record<string, unknown>) => {
      applyDanmakuDisplayConfig(player, patch);
    },
    [player],
  );

  if (!settings) {
    return null;
  }

  return (
    <section className='flex shrink-0 flex-col gap-2'>
      <SectionTitle as='h3' label='显示' />
      <div className='shrink-0 divide-y divide-gray-900/[0.06] overflow-hidden rounded-xl bg-gray-900/[0.03] dark:divide-white/[0.06] dark:bg-white/[0.04]'>
        <div className='flex min-h-12 items-center justify-between gap-3 px-3 py-2'>
          <span
            id={modeLabelId}
            className='shrink-0 text-[13px] text-gray-700 dark:text-gray-200'
          >
            按类型屏蔽
          </span>
          <div
            role='group'
            aria-labelledby={modeLabelId}
            className={SEGMENT_GROUP_CLASS}
          >
            {DANMAKU_MODE_OPTIONS.map((item) => {
              const blocked = !settings.modes.includes(item.mode);
              return (
                <button
                  key={item.mode}
                  type='button'
                  aria-pressed={blocked}
                  className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${
                    blocked ? SEGMENT_ACTIVE_CLASS : SEGMENT_IDLE_CLASS
                  }`}
                  onClick={() =>
                    updateConfig({
                      modes: toggleDanmakuMode(settings.modes, item.mode),
                    })
                  }
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <OptionSwitchRow
          label='防止弹幕重叠'
          checked={settings.antiOverlap}
          onChange={(next) => updateConfig({ antiOverlap: next })}
          className='w-full !rounded-none px-3'
        />

        <OptionSwitchRow
          label='同步视频速度'
          checked={settings.synchronousPlayback}
          onChange={(next) => updateConfig({ synchronousPlayback: next })}
          className='w-full !rounded-none px-3'
        />

        <DisplayRangeRow
          label='不透明度'
          min={settings.opacityRange.min}
          max={settings.opacityRange.max}
          value={settings.opacityPercent}
          valueText={`${settings.opacityPercent}%`}
          onChange={(value) =>
            updateConfig(
              buildDanmakuOpacityConfig(value, settings.opacityRange),
            )
          }
        />

        <div className='flex flex-col gap-2 px-3 py-2.5'>
          <span
            id={marginLabelId}
            className='text-[13px] text-gray-700 dark:text-gray-200'
          >
            显示区域
          </span>
          <div
            role='group'
            aria-labelledby={marginLabelId}
            className={SEGMENT_GROUP_CLASS}
          >
            {settings.marginSteps.map((step, index) => {
              const active = index === settings.marginIndex;
              return (
                <button
                  key={step.name}
                  type='button'
                  aria-pressed={active}
                  className={`h-8 min-w-0 flex-1 whitespace-nowrap rounded-md px-1 text-center text-xs font-medium transition-colors ${
                    active ? SEGMENT_ACTIVE_CLASS : SEGMENT_IDLE_CLASS
                  }`}
                  onClick={() => updateConfig(buildDanmakuMarginConfig(step))}
                >
                  {step.name}
                </button>
              );
            })}
          </div>
        </div>

        <DisplayRangeRow
          label='弹幕字号'
          min={settings.fontSizeRange.min}
          max={settings.fontSizeRange.max}
          value={settings.fontSize}
          valueText={`${settings.fontSize}px`}
          onChange={(value) =>
            updateConfig(
              buildDanmakuFontSizeConfig(value, settings.fontSizeRange),
            )
          }
        />

        <div className='flex flex-col gap-2 px-3 py-2.5'>
          <span
            id={speedLabelId}
            className='text-[13px] text-gray-700 dark:text-gray-200'
          >
            弹幕速度
          </span>
          <div
            role='group'
            aria-labelledby={speedLabelId}
            className={SEGMENT_GROUP_CLASS}
          >
            {settings.speedSteps.map((step, index) => {
              const active = index === settings.speedIndex;
              return (
                <button
                  key={step.name}
                  type='button'
                  aria-pressed={active}
                  className={`h-8 min-w-0 flex-1 whitespace-nowrap rounded-md px-1 text-center text-xs font-medium transition-colors ${
                    active ? SEGMENT_ACTIVE_CLASS : SEGMENT_IDLE_CLASS
                  }`}
                  onClick={() => updateConfig(buildDanmakuSpeedConfig(step))}
                >
                  {step.name}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
