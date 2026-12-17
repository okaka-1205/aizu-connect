import test from "node:test";
import assert from "node:assert/strict";
import { externalNotificationKind } from "../lib/callables/pushNotifications.js";

test("external notifications include explicit poll delivery categories", () => {
  assert.equal(externalNotificationKind({ type: "application_updated", applicationStatus: "confirmed" }), "confirmed");
  assert.equal(externalNotificationKind({ type: "event_cancelled" }), "cancelled");
  assert.equal(externalNotificationKind({ type: "important_notice" }), "important");
  const poll = {type:"event_poll", targetType:"event_poll"};
  assert.equal(externalNotificationKind({...poll, pollDelivery:"initial"}), "pollInitial");
  assert.equal(externalNotificationKind({...poll, pollDelivery:"reminder"}), "pollReminder");
  assert.equal(externalNotificationKind({
    type:"event_inquiry", targetType:"event_inquiry", inquiryReply:true,
  }), "inquiryReply");
  for (const item of [
    poll,
    {...poll, pollDelivery:"unknown"},
    { type: "application_updated", applicationStatus: "pending" },
    { type: "event_notice" },
    { type: "event_reminder" },
    { type: "new_message" },
    { type: "event_inquiry" },
  ]) assert.equal(externalNotificationKind(item), null);
});
