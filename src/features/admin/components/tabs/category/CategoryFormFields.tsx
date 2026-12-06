'use client';

import { useEffect, useMemo, useState } from 'react';

import AdminSelect from '@/components/admin/AdminSelect';
import { AdminStatusSwitch } from '@/features/admin/components/AdminStatusSwitch';
import {
  ADMIN_SELECT_SIZE,
  inputStyles,
} from '@/features/admin/lib/buttonStyles';
import { CustomCategory } from '@/features/admin/types/internal';
import {
  buildSourceCategoryQuery,
  parseSourceCategoryQuery,
} from '@/lib/source-category';
import { getErrorMessage } from '@/lib/user-facing-error';
import { AdminConfig } from '@/types/admin';

const LABEL_CLASS =
  'mb-1 block text-sm font-medium text-gray-900 dark:text-gray-100';

const ORIGIN_OPTIONS = [
  { value: 'douban', label: '豆瓣标签' },
  { value: 'source', label: '源站分类' },
];

const DOUBAN_TYPE_OPTIONS = [
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '电视剧' },
];

interface SourceClass {
  id: number;
  pid: number;
  name: string;
}

type ClassesState =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; classes: SourceClass[] }
  | { status: 'error'; message: string };

async function fetchSourceClasses(sourceKey: string): Promise<SourceClass[]> {
  const response = await fetch(
    `/api/admin/source-classes?source=${encodeURIComponent(sourceKey)}`,
  );
  const data = (await response.json().catch(() => null)) as {
    classes?: SourceClass[];
    error?: string;
  } | null;
  if (!response.ok || !Array.isArray(data?.classes)) {
    throw new Error(data?.error || '无法读取该源的分类');
  }
  return data.classes;
}

function useSourceClasses(sourceKey: string): ClassesState {
  const [state, setState] = useState<ClassesState>({ status: 'idle' });

  useEffect(() => {
    if (!sourceKey) {
      setState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    fetchSourceClasses(sourceKey)
      .then((classes) => {
        if (!cancelled) setState({ status: 'ready', classes });
      })
      .catch((error) => {
        if (!cancelled) {
          setState({
            status: 'error',
            message: getErrorMessage(error, '无法读取该源的分类'),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sourceKey]);

  return state;
}

// 父分类在前、子分类紧随其后，子分类带父名便于区分同名子类
function toClassOptions(classes: SourceClass[]) {
  const byId = new Map(classes.map((item) => [item.id, item]));
  const parents = classes.filter((item) => !byId.has(item.pid));
  return parents.flatMap((parent) => [
    { value: String(parent.id), label: parent.name },
    ...classes
      .filter((item) => item.pid === parent.id)
      .map((child) => ({
        value: String(child.id),
        label: `${parent.name} · ${child.name}`,
      })),
  ]);
}

interface CategoryFormFieldsProps {
  category: CustomCategory;
  sources: AdminConfig['SourceConfig'];
  onChange: (value: CustomCategory) => void;
}

export function CategoryFormFields({
  category,
  sources,
  onChange,
}: CategoryFormFieldsProps) {
  const isSource = category.type === 'source';
  const binding = isSource ? parseSourceCategoryQuery(category.query) : null;
  // 未选分类时 query 只记源 key，选定分类后才是完整的 key:typeId
  const sourceKey = isSource ? (binding?.sourceKey ?? category.query) : '';
  const classesState = useSourceClasses(sourceKey);

  const sourceOptions = useMemo(
    () =>
      sources.map((source) => ({
        value: source.key,
        label: source.disabled ? `${source.name}（已禁用）` : source.name,
      })),
    [sources],
  );
  const classOptions = useMemo(
    () =>
      classesState.status === 'ready'
        ? toClassOptions(classesState.classes)
        : [],
    [classesState],
  );

  const handleOriginChange = (origin: string) => {
    if ((origin === 'source') === isSource) return;
    onChange({
      ...category,
      type: origin === 'source' ? 'source' : 'movie',
      query: '',
    });
  };

  const handleClassChange = (value: string) => {
    const selected =
      classesState.status === 'ready'
        ? classesState.classes.find((item) => String(item.id) === value)
        : undefined;
    if (!selected) return;
    onChange({
      ...category,
      name: category.name?.trim() ? category.name : selected.name,
      query: buildSourceCategoryQuery(sourceKey, selected.id),
    });
  };

  const classPlaceholder =
    classesState.status === 'loading'
      ? '正在读取分类…'
      : classesState.status === 'ready' && classOptions.length === 0
        ? '该源没有分类'
        : '选择分类';

  return (
    <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
      <div>
        <label className={LABEL_CLASS}>分类名称</label>
        <input
          type='text'
          value={category.name || ''}
          maxLength={64}
          onChange={(event) =>
            onChange({ ...category, name: event.target.value })
          }
          className={`w-full ${inputStyles.withFocus}`}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>数据来源</label>
        <AdminSelect
          ariaLabel='数据来源'
          size={ADMIN_SELECT_SIZE}
          value={isSource ? 'source' : 'douban'}
          onChange={handleOriginChange}
          options={ORIGIN_OPTIONS}
        />
      </div>

      {isSource ? (
        <>
          <div>
            <label className={LABEL_CLASS}>视频源</label>
            <AdminSelect
              ariaLabel='视频源'
              size={ADMIN_SELECT_SIZE}
              value={sourceKey}
              placeholder='选择视频源'
              onChange={(value) => onChange({ ...category, query: value })}
              options={sourceOptions}
            />
          </div>
          <div>
            <label className={LABEL_CLASS}>源站分类</label>
            <AdminSelect
              ariaLabel='源站分类'
              size={ADMIN_SELECT_SIZE}
              value={binding ? String(binding.typeId) : ''}
              placeholder={classPlaceholder}
              disabled={classesState.status !== 'ready'}
              onChange={handleClassChange}
              options={classOptions}
            />
            {classesState.status === 'error' && (
              <p role='alert' className='mt-1 text-xs text-red-600'>
                {classesState.message}
              </p>
            )}
          </div>
        </>
      ) : (
        <>
          <div>
            <label className={LABEL_CLASS}>类型</label>
            <AdminSelect
              ariaLabel='类型'
              size={ADMIN_SELECT_SIZE}
              value={category.type}
              onChange={(value) => {
                if (value === 'movie' || value === 'tv') {
                  onChange({ ...category, type: value });
                }
              }}
              options={DOUBAN_TYPE_OPTIONS}
            />
          </div>
          <div>
            <label className={LABEL_CLASS}>豆瓣标签</label>
            <input
              type='text'
              value={category.query}
              maxLength={200}
              onChange={(event) =>
                onChange({ ...category, query: event.target.value })
              }
              className={`w-full ${inputStyles.withFocus}`}
            />
          </div>
        </>
      )}

      <div className='flex items-center justify-between gap-3 sm:col-span-2'>
        <span className='text-sm font-medium text-gray-900 dark:text-gray-100'>
          在顶栏独立显示
        </span>
        <AdminStatusSwitch
          enabled={!!category.channel}
          ariaLabel='在顶栏独立显示'
          onToggle={() => onChange({ ...category, channel: !category.channel })}
        />
      </div>
    </div>
  );
}

// 豆瓣分类要求关键词非空，源站分类要求已选定具体分类
export function isCategoryFormComplete(category: CustomCategory): boolean {
  if (!category.name?.trim()) return false;
  return category.type === 'source'
    ? parseSourceCategoryQuery(category.query) !== null
    : category.query.trim().length > 0;
}
