'use client';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CartItem } from '@/types';

// Fallback only, for the first render before GET /settings answers. The real rate comes
// from the food court config: the cart used to carry its own hard-coded 0.0825 and a
// hard-coded "Tax (8.25%)" label, so a rate change quoted the customer one total and
// charged another.
const FALLBACK_TAX_RATE = 0.0825;

interface CartStore {
  items: CartItem[];
  sessionId: string | null;
  tableId: string | null;
  tableNumber: string | null;
  taxRate: number;

  addItem: (item: Omit<CartItem, 'itemKey'>) => void;
  updateQuantity: (itemKey: string, quantity: number) => void;
  removeItem: (itemKey: string) => void;
  clearCart: () => void;
  setSession: (sessionId: string, tableId: string | null, tableNumber: string | null) => void;
  setTaxRate: (taxRate: number) => void;

  itemCount: () => number;
  subtotal: () => number;
  tax: () => number;
  total: () => number;
  itemsByVendor: () => Record<string, CartItem[]>;
}

function makeItemKey(item: Omit<CartItem, 'itemKey'>): string {
  const modKey = item.selectedModifiers
    .map((m) => m.modifierId)
    .sort()
    .join(',');
  return `${item.menuItemId}::${modKey}::${item.specialInstructions}`;
}

export const useCartStore = create<CartStore>()(
  persist(
    (set, get) => ({
      items: [],
      sessionId: null,
      tableId: null,
      tableNumber: null,
      taxRate: FALLBACK_TAX_RATE,

      addItem: (item) => {
        const key = makeItemKey(item);
        set((state) => {
          const existing = state.items.find((i) => i.itemKey === key);
          if (existing) {
            return {
              items: state.items.map((i) =>
                i.itemKey === key
                  ? { ...i, quantity: i.quantity + item.quantity }
                  : i,
              ),
            };
          }
          return { items: [...state.items, { ...item, itemKey: key }] };
        });
      },

      updateQuantity: (itemKey, quantity) => {
        if (quantity <= 0) {
          get().removeItem(itemKey);
          return;
        }
        set((state) => ({
          items: state.items.map((i) =>
            i.itemKey === itemKey ? { ...i, quantity } : i,
          ),
        }));
      },

      removeItem: (itemKey) => {
        set((state) => ({
          items: state.items.filter((i) => i.itemKey !== itemKey),
        }));
      },

      clearCart: () => set({ items: [] }),

      setSession: (sessionId, tableId, tableNumber) => {
        set({ sessionId, tableId, tableNumber });
      },

      setTaxRate: (taxRate) => set({ taxRate }),

      itemCount: () => get().items.reduce((sum, i) => sum + i.quantity, 0),

      subtotal: () =>
        get().items.reduce((sum, i) => {
          const modTotal = i.selectedModifiers.reduce(
            (ms, m) => ms + m.priceDelta,
            0,
          );
          return sum + (i.unitPrice + modTotal) * i.quantity;
        }, 0),

      tax: () => get().subtotal() * get().taxRate,

      total: () => get().subtotal() + get().tax(),

      itemsByVendor: () => {
        const grouped: Record<string, CartItem[]> = {};
        for (const item of get().items) {
          if (!grouped[item.vendorId]) grouped[item.vendorId] = [];
          grouped[item.vendorId].push(item);
        }
        return grouped;
      },
    }),
    { name: 'fv-cart' },
  ),
);
