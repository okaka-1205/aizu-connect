import { expect, it } from "vitest";
import { retainPushEdits } from "./retainPushEdits";

it("preserves unsaved changes while picking up edits made on another device", () => {
  const base = {confirmed:true, cancelled:true, important:true, pollInitial:false, pollReminder:false, inquiryReply:false};
  const saved = {...base, cancelled:false};
  const edited = {...base, inquiryReply:true};
  expect(retainPushEdits(base, edited, saved)).toEqual({...saved, inquiryReply:true});
  expect(retainPushEdits(base, base, saved)).toEqual(saved);
  expect(saved.inquiryReply).toBe(false);
});
