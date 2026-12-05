import { Check } from 'lucide-react';

// 按钮右上角的完成 / 选中角标；宿主需 relative
export function CornerCheck({ className }: { className: string }) {
  return (
    <Check
      aria-hidden
      strokeWidth={3}
      className={`pointer-events-none absolute right-1 top-1 h-2.5 w-2.5 ${className}`}
    />
  );
}
