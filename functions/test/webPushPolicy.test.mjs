import test from "node:test";
import assert from "node:assert/strict";
import { externalNotificationKind } from "../lib/callables/pushNotifications.js";

test("external notifications are restricted to confirmation, cancellation and important notices", () => {
  assert.equal(externalNotificationKind({ type: "application_updated", applicationStatus: "confirmed" }), "confirmed");
  assert.equal(externalNotificationKind({ type: "event_cancelled" }), "cancelled");
  assert.equal(externalNotificationKind({ type: "important_notice" }), "important");
  for (const item of [
    { type: "application_updated", applicationStatus: "pending" },
    { type: "event_notice" },
    { type: "event_reminder" },
    { type: "new_message" },
    { type: "event_inquiry" },
  ]) assert.equal(externalNotificationKind(item), null);
});
