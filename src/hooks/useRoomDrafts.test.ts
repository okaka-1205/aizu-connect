import { describe, expect, it } from "vitest";
import { createRoomDrafts } from "./useRoomDrafts";

describe("room draft isolation", () => {
  it("restores only the originating room on a late error", async () => {
    const session = createRoomDrafts("student");
    session.update("A", "Aの文面");
    const failed = session.send("A", async () => { throw Error("失敗"); });
    expect(session.read("A")).toBe("");
    expect(session.read("B")).toBe("");
    session.update("B", "Bの文面");
    await expect(failed).rejects.toThrow("失敗");
    expect(session.read("A")).toBe("Aの文面");
    expect(session.read("B")).toBe("Bの文面");
    await session.send("A", async (roomId, text) => {
      expect([roomId, text]).toEqual(["A", "Aの文面"]);
    });
    expect(session.read("A")).toBe("");
    expect(session.read("B")).toBe("Bの文面");
  });

  it.each(["新しい下書き", ""])("preserves subsequent edits %j and isolates logins", async (text) => {
    const session = createRoomDrafts("organization");
    session.update("A", "送信中");
    const failed = session.send("A", async () => { throw Error("失敗"); });
    session.update("A", text);
    const login = createRoomDrafts("organization");
    await expect(failed).rejects.toThrow("失敗");
    expect(session.read("A")).toBe(text);
    expect(login.read("A")).toBe("");
    expect(createRoomDrafts("student").read("A")).toBe("");
  });
});
