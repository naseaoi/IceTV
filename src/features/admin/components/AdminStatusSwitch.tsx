import { ADMIN_SWITCH_SIZE_CLASS } from '@/features/admin/lib/buttonStyles';

interface AdminStatusSwitchProps {
  enabled: boolean;
  disabled?: boolean;
  isLoading?: boolean;
  ariaLabel: string;
  title?: string;
  onToggle: () => void;
}

export function AdminStatusSwitch({
  enabled,
  isLoading = false,
  disabled = false,
  ariaLabel,
  title,
  onToggle,
}: AdminStatusSwitchProps) {
  return (
    <button
      type='button'
      role='switch'
      aria-checked={enabled}
      aria-label={ariaLabel}
      onClick={onToggle}
      disabled={isLoading || disabled}
      className={`relative inline-flex ${ADMIN_SWITCH_SIZE_CLASS} shrink-0 rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 ${
        enabled
          ? 'bg-brand-500 dark:bg-brand-600'
          : 'bg-gray-300 dark:bg-gray-600'
      } ${isLoading || disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
      title={title ?? (enabled ? '点击禁用' : '点击启用')}
    >
      <span
        aria-hidden='true'
        className={`pointer-events-none absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
          enabled ? 'translate-x-5' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}
