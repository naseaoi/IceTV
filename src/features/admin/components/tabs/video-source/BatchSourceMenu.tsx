'use client';

import AdminBatchMenu from '@/features/admin/components/AdminBatchMenu';
import type { SourceProxyMode } from '@/lib/proxy-modes';

interface BatchSourceMenuProps {
  selectedCount: number;
  isEnableLoading: boolean;
  isDisableLoading: boolean;
  isDeleteLoading: boolean;
  isValidationLoading: boolean;
  isBrowserRouteLoading: boolean;
  isServerRouteLoading: boolean;
  isRelayRouteLoading: boolean;
  isAutoRouteLoading: boolean;
  isAdminOnlyLoading: boolean;
  isBrowseLoading: boolean;
  isPublicLoading: boolean;
  onEnable: () => void;
  onDisable: () => void;
  onDelete: () => void;
  onValidate: () => void;
  onSetProxyMode: (proxyMode: SourceProxyMode) => void;
  onSetAdminOnly: (adminOnly: boolean) => void;
  onSetBrowse: (browseDisabled: boolean) => void;
}

export function BatchSourceMenu({
  selectedCount,
  isEnableLoading,
  isDisableLoading,
  isDeleteLoading,
  isValidationLoading,
  isBrowserRouteLoading,
  isServerRouteLoading,
  isRelayRouteLoading,
  isAutoRouteLoading,
  isAdminOnlyLoading,
  isBrowseLoading,
  isPublicLoading,
  onEnable,
  onDisable,
  onDelete,
  onValidate,
  onSetProxyMode,
  onSetAdminOnly,
  onSetBrowse,
}: BatchSourceMenuProps) {
  const routeItems: Array<{
    label: string;
    mode: SourceProxyMode;
    loading: boolean;
  }> = [
    { label: '浏览器直连', mode: 'browser', loading: isBrowserRouteLoading },
    { label: '服务端代理', mode: 'server', loading: isServerRouteLoading },
    { label: '清单中转', mode: 'relay', loading: isRelayRouteLoading },
    { label: '自动选择', mode: 'auto', loading: isAutoRouteLoading },
  ];
  const scopeItems = [
    { label: '仅管理员可用', adminOnly: true, loading: isAdminOnlyLoading },
    { label: '所有用户可用', adminOnly: false, loading: isPublicLoading },
  ];

  return (
    <AdminBatchMenu
      disabled={selectedCount === 0}
      groups={[
        {
          items: [
            {
              label: isEnableLoading ? '启用中...' : '启用',
              disabled: isEnableLoading,
              onSelect: onEnable,
            },
            {
              label: isDisableLoading ? '禁用中...' : '禁用',
              disabled: isDisableLoading,
              onSelect: onDisable,
            },
            {
              label: isValidationLoading ? '检测中...' : '检测',
              disabled: isValidationLoading,
              onSelect: onValidate,
            },
          ],
        },
        {
          label: '流量路由',
          items: routeItems.map((item) => ({
            label: item.loading ? '设置中...' : item.label,
            disabled: item.loading,
            onSelect: () => onSetProxyMode(item.mode),
          })),
        },
        {
          label: '分类浏览',
          items: [false, true].map((disabled) => ({
            label: disabled ? '关闭分类浏览' : '开启分类浏览',
            disabled: isBrowseLoading,
            onSelect: () => onSetBrowse(disabled),
          })),
        },
        {
          label: '可见范围',
          items: scopeItems.map((item) => ({
            label: item.loading ? '设置中...' : item.label,
            disabled: item.loading,
            onSelect: () => onSetAdminOnly(item.adminOnly),
          })),
        },
        {
          items: [
            {
              label: isDeleteLoading ? '删除中...' : '删除',
              disabled: isDeleteLoading,
              danger: true,
              onSelect: onDelete,
            },
          ],
        },
      ]}
    />
  );
}
