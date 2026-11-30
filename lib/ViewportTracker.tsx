import React, { createContext, useContext, useMemo, useSyncExternalStore, ReactNode } from 'react';

// Which feed items are on screen. Kept outside React state so a scroll only
// re-renders the cards whose visibility flipped, not every mounted card.
function createStore() {
  let visible = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    has: (id: string) => visible.has(id),
    update(items: string[]) {
      visible = new Set(items);
      notify();
    },
    remove(id: string) {
      if (!visible.has(id)) return;
      visible = new Set(visible);
      visible.delete(id);
      notify();
    },
  };
}

type Store = ReturnType<typeof createStore>;

interface ViewportTrackerContextType {
  store: Store | null;
  registerItem: (id: string) => void;
  unregisterItem: (id: string) => void;
  updateVisibleItems: (items: string[]) => void;
}

const ViewportTrackerContext = createContext<ViewportTrackerContextType | undefined>(undefined);

export function ViewportTrackerProvider({ children }: { children: ReactNode }) {
  const value = useMemo<ViewportTrackerContextType>(() => {
    const store = createStore();
    return {
      store,
      registerItem: () => {},
      unregisterItem: store.remove,
      updateVisibleItems: store.update,
    };
  }, []);

  return <ViewportTrackerContext.Provider value={value}>{children}</ViewportTrackerContext.Provider>;
}

// Safe fallback when used outside a provider — treats all items as visible
const fallbackContext: ViewportTrackerContextType = {
  store: null,
  registerItem: () => {},
  unregisterItem: () => {},
  updateVisibleItems: () => {},
};
const noSubscribe = () => () => {};

export function useViewportTracker() {
  return useContext(ViewportTrackerContext) ?? fallbackContext;
}

/** Re-renders only when this item's visibility changes. */
export function useIsItemVisible(id: string) {
  const { store } = useViewportTracker();
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    () => (store ? store.has(id) : true),
  );
}
