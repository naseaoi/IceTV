'use client';

import { X } from 'lucide-react';

import {
  MODAL_CLOSE_BUTTON_CLASS,
  MODAL_TITLE_CLASS,
} from '@/components/modals/modal-styles';
import ModalShell from '@/components/modals/ModalShell';
import {
  CategoryFormFields,
  isCategoryFormComplete,
} from '@/features/admin/components/tabs/category/CategoryFormFields';
import { buttonStyles } from '@/features/admin/lib/buttonStyles';
import { CustomCategory } from '@/features/admin/types/internal';
import { AdminConfig } from '@/types/admin';

interface CategoryFormModalProps {
  mode: 'add' | 'edit';
  category: CustomCategory | null;
  sources: AdminConfig['SourceConfig'];
  error?: string;
  onChange: (value: CustomCategory) => void;
  onSubmit: () => void;
  onCancel: () => void;
  isSubmitting: boolean;
}

export function CategoryFormModal({
  mode,
  category,
  sources,
  error,
  onChange,
  onSubmit,
  onCancel,
  isSubmitting,
}: CategoryFormModalProps) {
  const disabled =
    !category || !isCategoryFormComplete(category) || isSubmitting;
  const submitLabel =
    mode === 'add'
      ? isSubmitting
        ? '添加中...'
        : '添加'
      : isSubmitting
        ? '保存中...'
        : '保存';

  return (
    <ModalShell
      isOpen={!!category}
      onClose={onCancel}
      panelClassName='max-w-2xl max-h-[80vh] overflow-y-auto'
    >
      {error && (
        <p role='alert' className='px-4 pt-3 text-sm text-red-600'>
          {error}
        </p>
      )}
      {category && (
        <div className='space-y-4 p-4 sm:p-6'>
          <div className='flex items-start justify-between gap-3'>
            <h5 className={MODAL_TITLE_CLASS}>
              {mode === 'add' ? '添加分类' : '编辑分类'}
            </h5>
            <button
              type='button'
              onClick={onCancel}
              aria-label='关闭'
              className={MODAL_CLOSE_BUTTON_CLASS}
            >
              <X className='h-5 w-5' />
            </button>
          </div>
          <CategoryFormFields
            category={category}
            sources={sources}
            onChange={onChange}
          />
          <div className='flex justify-end space-x-2'>
            <button
              type='button'
              onClick={onCancel}
              className={buttonStyles.outline}
            >
              取消
            </button>
            <button
              type='button'
              onClick={onSubmit}
              disabled={disabled}
              className={`${buttonStyles.primary} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {submitLabel}
            </button>
          </div>
        </div>
      )}
    </ModalShell>
  );
}
