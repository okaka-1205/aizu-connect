import {onCall} from "firebase-functions/v2/https";
import {onDocumentCreated} from "firebase-functions/v2/firestore";
import {monitorDelivery} from "../lib/eventOperationLog";
import {activeCallableOptions, verifiedUid} from "../lib/activeCallable";
import {
  dispatchNotice,
  handleEventContact,
} from "../services/eventContacts";

export const eventContact = onCall(activeCallableOptions, (request) =>
  handleEventContact(verifiedUid(request), request.data ?? {}),
);

export const deliverEventNotice = onDocumentCreated(
  {
    document:
      "events/{eventId}/contactNotices/{noticeId}/noticeDeliveries/{jobId}",
    retry: true,
    region: "asia-northeast1",
  },
  (event) => monitorDelivery("notice_delivery", () =>
    dispatchNotice(
      event.params.eventId,
      event.params.noticeId,
      event.params.jobId,
    )),
);
