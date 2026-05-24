import { Dispatch, SetStateAction, useState } from 'react';

export type ConfirmModalState = {
  show: boolean;
  title: string;
  message: string;
  checkboxLabel?: string;
  onConfirm: (checked?: boolean) => void;
  type: 'danger' | 'info';
};

export type UseConfirmModalResult = {
  confirmModal: ConfirmModalState;
  setConfirmModal: Dispatch<SetStateAction<ConfirmModalState>>;
};

/**
 * 管理共用確認視窗狀態。
 */
export const useConfirmModal = (): UseConfirmModalResult => {
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>({
    show: false,
    title: '',
    message: '',
    onConfirm: () => {},
    type: 'info'
  });

  return { confirmModal, setConfirmModal };
};
