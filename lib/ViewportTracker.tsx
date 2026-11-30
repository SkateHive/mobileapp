import React, { createContext, useContext, useState, useSyncExternalStore, ReactNode } from 'react';

// Which feed items are on screen. Kept outside React state so a scroll only
// re-renders the cards whose visibility flipped, not every mounted card.
// The feed replaces the whole list on every viewability change, so cards
// don't register or unregister themselves: a card unmounting elsewhere (the
// conversation drawer shows the same permlink) must not hide the feed's one.
function createStore() {
  let visible = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    has: (id: string) => visible.has(id),
    updateVisibleItems(items: string[]) {
      visible = new Set(items);
      listeners.forEach((l) => l());
    },
  };
}

type Store = ReturnType<typeof createStore>;

const ViewportTrackerContext = createContext<Store | null>(null);

export function ViewportTrackerProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createStore);
  return <ViewportTrackerContext.Provider value={store}>{children}</ViewportTrackerContext.Provider>;
}

const noop = () => {};
const noSubscribe = () => noop;

export function useViewportTracker() {
  return { updateVisibleItems: useContext(ViewportTrackerContext)?.updateVisibleItems ?? noop };
}

/** Re-renders only when this item's visibility changes. Outside a provider every item counts as visible. */
export function useIsItemVisible(id: string) {
  const store = useContext(ViewportTrackerContext);
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    () => (store ? store.has(id) : true),
  );
}
