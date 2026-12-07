import { create } from "zustand";

interface TraceObservatoryState {
  readonly openThreadKey: string | null;
  readonly open: (threadKey: string) => void;
  readonly close: () => void;
  readonly toggle: (threadKey: string) => void;
}

export const useTraceObservatoryStore = create<TraceObservatoryState>((set) => ({
  openThreadKey: null,
  open: (threadKey) => set({ openThreadKey: threadKey }),
  close: () => set({ openThreadKey: null }),
  toggle: (threadKey) =>
    set((state) => ({
      openThreadKey: state.openThreadKey === threadKey ? null : threadKey,
    })),
}));
