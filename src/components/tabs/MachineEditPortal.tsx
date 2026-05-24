import { AnimatePresence } from 'motion/react';
import { DEFAULT_PRICE_MAP } from '../../constants';
import { db, dbDoc } from '../../localData';
import { increment, writeBatch } from '../../localDb';
import type { Customer, Order, SystemSettings } from '../../types';
import { normalizeVariantDetails } from '../../utils/normalize';
import { addOperationLog, createRestoreSnapshot } from '../../hooks/useOperationLog';
import { handleLocalDataError, OperationType } from './tabSupport';
import { MachineEditModal } from './MachineEditModal';

interface MachineEditPortalProps {
  editingMachine: any | null;
  setEditingMachine: (machine: any | null) => void;
  machines: any[];
  orders: Order[];
  customers: Customer[];
  settings: SystemSettings | null;
  showToast: (message: string, type?: 'success' | 'error') => void;
  setConfirmModal: (modal: any) => void;
}

// 集中處理機台編輯 Modal 與同步訂單邏輯，讓 App.tsx 只保留主骨架。
export const MachineEditPortal = ({
  editingMachine,
  setEditingMachine,
  machines,
  orders,
  customers,
  settings,
  showToast,
  setConfirmModal
}: MachineEditPortalProps) => {
  const handleSaveEditedMachine = async (
    data: any,
    oldName: string,
    variantMapping: Record<string, string>,
    syncWithOrders: boolean = true
  ) => {
    const now = new Date().toISOString();
    const updateData = {
      name: data.name,
      defaultPrice: data.defaultPrice,
      variants: data.variants,
      variantDetails: normalizeVariantDetails(data.variants || [], data.variantDetails),
      imageUrl: data.imageUrl,
      updatedAt: now
    };

    try {
      const undoSnapshot = await createRestoreSnapshot();
      const batch = writeBatch(db);

      if (data.id) {
        batch.update(dbDoc('machines', data.id), updateData);
      } else {
        const newDocRef = dbDoc('machines');
        batch.set(newDocRef, { ...updateData, createdAt: now });
      }

      if (syncWithOrders) {
        const nameToMatch = oldName || data.name;
        const affectedOrders = orders.filter((order) => order.items.some((item) => item.machineName === nameToMatch));
        const customerDiffs: Record<string, number> = {};

        affectedOrders.forEach((order) => {
          let changed = false;
          const newItems = order.items.map((item) => {
            if (item.machineName === nameToMatch) {
              changed = true;
              const itemPrice = (settings?.priceMap?.[data.defaultPrice] || DEFAULT_PRICE_MAP[data.defaultPrice] || 0)
                + (item.variant?.includes('(環保)') ? 10 : 0);

              let newVariantName = item.variant;
              if (item.variant) {
                const isEco = item.variant.includes('(環保)');
                const baseVariant = item.variant.replace(' (環保)', '').replace('(環保)', '').trim();
                if (variantMapping[baseVariant]) {
                  newVariantName = variantMapping[baseVariant] + (isEco ? ' (環保)' : '');
                }
              }

              return {
                ...item,
                machineName: data.name,
                price: itemPrice,
                variant: newVariantName,
                subtotal: itemPrice * item.quantity
              };
            }
            return item;
          });

          if (changed) {
            const newTotalAmount = newItems.reduce((sum, item) => sum + item.subtotal, 0);
            const diff = newTotalAmount - order.totalAmount;
            if (diff !== 0) {
              customerDiffs[order.customerId] = (customerDiffs[order.customerId] || 0) + diff;
            }
            batch.update(dbDoc('orders', order.id), {
              items: newItems,
              totalAmount: newTotalAmount,
              customerName: order.customerName,
              updatedAt: now
            });
          }
        });

        Object.entries(customerDiffs).forEach(([customerId, diff]) => {
          batch.update(dbDoc('customers', customerId), {
            totalSpent: increment(diff)
          });
        });
      }

      await batch.commit();
      await addOperationLog('machine_update', 'machine', `${oldName || data.name} 機台設定已更新`, data.name, {
        undoSnapshot,
        oldName,
        newName: data.name,
        variants: data.variants,
        syncWithOrders
      });
      showToast(syncWithOrders ? '機台設定與訂單已同步更新' : '機台設定已儲存');
      setEditingMachine(null);
    } catch (err: any) {
      if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
        showToast('儲存失敗：資料庫免費額度已滿', 'error');
      } else {
        showToast('儲存失敗', 'error');
      }
      setEditingMachine(null);
      handleLocalDataError(err, OperationType.WRITE, 'machines_sync');
    }
  };

  const handleDeleteMachine = (machineId: string, machineName: string) => {
    setConfirmModal({
      show: true,
      title: '刪除機台',
      message: `確定要刪除「${machineName}」嗎？`,
      checkboxLabel: '同時刪除包含此機台的所有訂單',
      type: 'danger',
      onConfirm: async (checked?: boolean) => {
        try {
          const undoSnapshot = await createRestoreSnapshot();
          const batch = writeBatch(db);
          batch.delete(dbDoc('machines', machineId));

          if (checked) {
            const affectedOrders = orders.filter((order) => order.items.some((item) => item.machineName === machineName));
            const customerDiffs: Record<string, { spent: number; items: number }> = {};

            affectedOrders.forEach((order) => {
              const isOnlyItem = order.items.every((item) => item.machineName === machineName);
              if (isOnlyItem) {
                batch.delete(dbDoc('orders', order.id));
                customerDiffs[order.customerId] = customerDiffs[order.customerId] || { spent: 0, items: 0 };
                customerDiffs[order.customerId].spent -= order.totalAmount;
                customerDiffs[order.customerId].items -= order.items.reduce((sum, item) => sum + item.quantity, 0);
              } else {
                const newItems = order.items.filter((item) => item.machineName !== machineName);
                const newTotal = newItems.reduce((sum, item) => sum + item.subtotal, 0);
                const diffSpent = newTotal - order.totalAmount;
                const diffItems = newItems.reduce((sum, item) => sum + item.quantity, 0)
                  - order.items.reduce((sum, item) => sum + item.quantity, 0);

                batch.update(dbDoc('orders', order.id), {
                  items: newItems,
                  totalAmount: newTotal
                });

                customerDiffs[order.customerId] = customerDiffs[order.customerId] || { spent: 0, items: 0 };
                customerDiffs[order.customerId].spent += diffSpent;
                customerDiffs[order.customerId].items += diffItems;
              }
            });

            Object.entries(customerDiffs).forEach(([customerId, diffs]) => {
              batch.update(dbDoc('customers', customerId), {
                totalSpent: increment(diffs.spent),
                totalItems: increment(diffs.items)
              });
            });
          }

          await batch.commit();
          await addOperationLog('machine_delete', 'machine', `已刪除機台：${machineName}`, machineName, {
            undoSnapshot,
            deleteRelatedOrders: Boolean(checked)
          });
          showToast('機台已刪除');
          setEditingMachine(null);
        } catch (err: any) {
          if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
            showToast('刪除失敗：資料庫免費額度已滿', 'error');
          } else {
            showToast('刪除失敗', 'error');
          }
          setEditingMachine(null);
          handleLocalDataError(err, OperationType.DELETE, `machines/${machineId}`);
        }
      }
    });
  };

  return (
    <AnimatePresence>
      {editingMachine && (
        <MachineEditModal
          machine={editingMachine}
          machines={machines}
          onClose={() => setEditingMachine(null)}
          onSave={handleSaveEditedMachine}
          onDelete={handleDeleteMachine}
          orders={orders}
          customers={customers}
          settings={settings}
          showToast={showToast}
          setConfirmModal={setConfirmModal}
        />
      )}
    </AnimatePresence>
  );
};
