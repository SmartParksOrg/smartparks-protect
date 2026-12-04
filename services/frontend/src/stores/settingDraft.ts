/**
 * The changes a person collects on a device's Settings tab before sending them (phase 53,
 * decision D457). Kept in this tab only, per device, so walking to another page and back
 * does not lose them; the server knows nothing of a draft until it is sent.
 */
import { create } from "zustand";

export type DraftValue = boolean | number | string;

interface SettingDraftState {
  drafts: Record<string, Record<string, DraftValue>>;
  set: (deviceId: string, key: string, value: DraftValue) => void;
  remove: (deviceId: string, key: string) => void;
  clear: (deviceId: string) => void;
}

export const useSettingDraftStore = create<SettingDraftState>()((set) => ({
  drafts: {},
  set: (deviceId, key, value) =>
    set((state) => ({
      drafts: {
        ...state.drafts,
        [deviceId]: { ...state.drafts[deviceId], [key]: value },
      },
    })),
  remove: (deviceId, key) =>
    set((state) => {
      const rest = { ...state.drafts[deviceId] };
      delete rest[key];
      return { drafts: { ...state.drafts, [deviceId]: rest } };
    }),
  clear: (deviceId) =>
    set((state) => ({ drafts: { ...state.drafts, [deviceId]: {} } })),
}));
