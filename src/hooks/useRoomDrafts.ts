import { useMemo, useSyncExternalStore } from "react";

// Each login owns a different instance. Never persist unsent text to storage.
export function createRoomDrafts(userId?: string) {
  const drafts = new Map<string, { text: string }>();
  const listeners = new Set<() => void>();
  function write(roomId: string, text: string) {
    const entry = { text };
    drafts.set(roomId, entry);
    listeners.forEach((listener) => listener());
    return entry;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read(roomId: string | null) {
      return roomId ? drafts.get(roomId)?.text ?? "" : "";
    },
    update(roomId: string | null, text: string) {
      if (roomId && userId) write(roomId, text);
    },
    async send(roomId: string | null, deliver: (roomId: string, text: string) => Promise<void>) {
      if (!roomId || !userId) return;
      const draft = drafts.get(roomId)?.text;
      if (!draft?.trim()) return;
      const pending = write(roomId, "");
      try {
        await deliver(roomId, draft.trim().slice(0, 2000));
      } catch (error) {
        // A subsequent edit or send owns a new entry, even if now empty.
        if (drafts.get(roomId) === pending) write(roomId, draft);
        throw error;
      }
    },
  };
}

export function useRoomDrafts(userId: string | undefined, roomId: string | null) {
  const drafts = useMemo(() => createRoomDrafts(userId), [userId]);
  const messageDraft = useSyncExternalStore(drafts.subscribe, () => drafts.read(roomId));
  return {
    messageDraft,
    setMessageDraft: (text: string) => drafts.update(roomId, text),
    sendDraft: (deliver: (id: string, text: string) => Promise<void>) => drafts.send(roomId, deliver),
  };
}
