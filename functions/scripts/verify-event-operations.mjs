import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const project = "demo-aizu-connect-e2e";
if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:18082" ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:19099") {
  throw new Error("Run with the demo E2E emulators and fixtures.");
}
initializeApp({ projectId: project });
const db = getFirestore();
const check = async (name, fn) => {
  await fn();
  console.log("VERIFIED", name);
};

async function signedIn(email,password="password123") {
  const result = await fetch("http://127.0.0.1:19099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(result.status, 200);
  const { idToken } = await result.json();
  return async (name, data, expected = 200) => {
    const response = await fetch(`http://127.0.0.1:15001/${project}/asia-northeast1/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken },
      body: JSON.stringify({ data }),
    });
    const payload = await response.json();
    assert.equal(response.status, expected, JSON.stringify(payload));
    return payload.result;
  };
}

const ownerId = "org-e2e-desktop";
const participant = "student-e2e-desktop";
const pending = "student-late-desktop";
const outsider = "student-late-mobile";
const [owner, student, waiting, other] = await Promise.all([
  signedIn(ownerId + "@example.com"),
  signedIn(participant + "@u-aizu.ac.jp"),
  signedIn(pending + "@u-aizu.ac.jp"),
  signedIn(outsider + "@u-aizu.ac.jp"),
]);
const base = (await db.doc("events/event-e2e-open-desktop").get()).data();
const eventId = "ops-" + randomUUID();
const future = Date.now() + 10 * 86400_000;
await db.doc("events/" + eventId).set({
  ...base, createdBy: ownerId, status: "published", startAt: Timestamp.fromMillis(future),
  endAt: Timestamp.fromMillis(future+3600_000), applicationDeadline: null, applicantCount: 2,
});
const row = (uid, status) => ({
  id:eventId+"_"+uid, eventId, studentId:uid, studentName:uid, organizationId:ownerId,status,
  emergencyContact:"private fixture",accessibilityNeeds:"private fixture",createdAt:Timestamp.now(),
});
await Promise.all([
  db.doc("eventApplications/" + eventId + "_" + participant).set(row(participant,"confirmed")),
  db.doc("eventApplications/" + eventId + "_" + pending).set(row(pending,"pending")),
]);
const withEvent = (call, name, params) => call(name, { eventId, ...params });

await check("#69 #84 attendance audience, acknowledgement, idempotency", async () => {
  const view = await withEvent(owner, "eventContact", { action:"list" });
  assert.equal(view.audiences.confirmed.count, 1);
  const requestId = randomUUID();
  const notice = {
    action:"publish",text:"Test only",audience:"confirmed",token:view.audiences.confirmed.token,
    important:true,requiresAck:true,requestId,
  };
  const { noticeId } = await withEvent(owner,"eventContact",notice);
  assert.equal((await withEvent(owner,"eventContact",notice)).noticeId,noticeId);
  assert.equal((await withEvent(owner,"eventContact",{action:"publishStatus",requestId})).text,notice.text);
  await owner("eventContact",{...notice,eventId,text:"Different"},409);
  await waiting("eventContact",{eventId,action:"list",noticeId},403);
  await withEvent(student,"eventContact",{action:"confirm",noticeId});
  await withEvent(student,"eventContact",{action:"confirm",noticeId});
  const published=(await withEvent(owner,"eventContact",{action:"list"})).history.find(n=>n.id===noticeId);
  assert.deepEqual(published.pending,[]);
  assert.equal((await withEvent(owner,"eventContact",{action:"remind",noticeId})).count,0);
});

await check("#83 reception receives only attendance fields and revocation takes effect", async () => {
  const targetId=outsider;
  await withEvent(owner,"manageEventStaff",{action:"invite",targetId,role:"reception"});
  const ref=db.doc(`eventStaff/${eventId}/operators/${targetId}`);
  const invitationId=(await ref.get()).get("invitationId");
  await other("getStaffRoster",{eventId},403);
  await withEvent(other,"manageEventStaff",{action:"accept",targetId,invitationId});
  const {rows}=await withEvent(other,"getStaffRoster",{});
  assert.equal(rows.length,2);
  assert.deepEqual(Object.keys(rows[0]).sort(),["id","status","studentName"]);
  await withEvent(owner,"manageEventStaff",{action:"revoke",targetId,invitationId});
  await other("getStaffRoster",{eventId},403);
});

await check("#77 invitations respect opt-in and response state", async () => {
  for(const call of [student,waiting,other]){
    await call("eventQuestionnaires",{action:"preferences",enabled:true});
  }
  await withEvent(owner,"eventQuestionnaires",{action:"recruitmentSave",targets:[participant,pending,outsider]});
  const preview=await withEvent(owner,"eventQuestionnaires",{action:"recruitmentList"});
  assert.equal(preview.applied,2);
  await owner("eventQuestionnaires",{eventId,action:"recruitmentSave",targets:[]},409);
  const savedRoster = await withEvent(owner,"eventQuestionnaires",{action:"recruitmentSave",targets:[...preview.targets,...Array(101).fill(participant)],revision:preview.revision});
  assert.notEqual(savedRoster.revision, preview.revision);
  assert.equal((await withEvent(owner,"eventQuestionnaires",{action:"recruitmentList"})).revision, savedRoster.revision);
  await owner("eventQuestionnaires",{eventId,action:"recruitmentSave",targets:[],revision:preview.revision},409);
  assert.equal(preview.missing,1);
  assert.equal(preview.available,1);
  await withEvent(other,"eventQuestionnaires",{action:"recruitmentDecline"});
  assert.equal((await withEvent(owner,"eventQuestionnaires",{action:"recruitmentRemind",preview:preview.preview})).sent,0);
});

await check("#87 private additional poll supports multiple dates and an edited answer", async () => {
  const pollId=randomUUID();
  const audiences=await withEvent(owner,"eventQuestionnaires",{action:"pollPreview"});
  await withEvent(owner,"eventQuestionnaires",{action:"pollCreate",pollId,title:"Test dates",
    audienceRevision:audiences.confirmed.revision,
    deadline:future,audience:"confirmed",questions:[{label:"Possible dates",kind:"dates",options:["Wed","Fri"]}]});
  await waiting("eventQuestionnaires",{eventId,action:"pollAnswer",pollId},403);
  await withEvent(student,"eventQuestionnaires",{action:"pollRespond",pollId,answers:[["Wed","Fri"]]});
  const {revision}=await withEvent(student,"eventQuestionnaires",{action:"pollAnswer",pollId});
  await withEvent(student,"eventQuestionnaires",{action:"pollRespond",pollId,revision,answers:[["Fri"]]});
  await student("eventQuestionnaires",{eventId,action:"pollRespond",pollId,revision,answers:[["Wed"]]},409);
  const results=await withEvent(owner,"eventQuestionnaires",{action:"pollSummary",pollId});
  assert.equal(results.responses.length,1);
  assert.deepEqual(results.responses[0].answers,[["Fri"]]);
  const reservation = await withEvent(owner,"eventQuestionnaires",{
    action:"pollSetReminder",pollId,at:Date.now()+600000});
  const {deliveryRecord} = await import("../lib/services/deliveryHistory.js");
  const record = deliveryRecord(eventId,"pollReminder",pollId,"auto:"+reservation.revision);
  await record.set({state:"retrying",sent:1});
  await withEvent(owner,"eventQuestionnaires",{
    action:"pollSetReminder",pollId,at:null,revision:reservation.revision});
  assert.equal((await record.get()).get("state"),"cancelled");
  assert.equal((await record.get()).get("sent"),1);
});

await check("#85 inquiry stays between the student and organizer", async () => {
  await withEvent(other,"eventContact",{action:"inquirySend",text:"A private inquiry",requestId:randomUUID()});
  const history=await withEvent(owner,"eventContact",{action:"inquiryHistory",targetId:outsider});
  assert.equal(history[0].text,"A private inquiry");
  assert.deepEqual(await withEvent(student,"eventContact",{action:"inquiryHistory",targetId:outsider}),[]);
});

await check("#86 recurring events are independent and retry-safe", async () => {
  const input={action:"create",requestId:randomUUID(),startTimes:[future+3*86400_000,future+10*86400_000],
    applicationHours:24,cancellationHours:6,imageUrl:"http://127.0.0.1:15173/event-community.svg"};
  assert.equal((await withEvent(owner,"manageEventSeries",input)).count,2);
  assert.equal((await withEvent(owner,"manageEventSeries",input)).count,2);
  const series=await db.collection("eventSeries").where("eventId","==",eventId).get();
  assert.equal(series.size,1);
  const items=await db.collection("events").where("seriesId","==",series.docs[0].id).get();
  assert.equal(items.size,2);
  for(const item of items.docs){
    assert.equal(item.get("startAt").toMillis()-item.get("applicationDeadline").toMillis(),86400_000);
    assert.equal(item.get("applicantCount"),0);
    assert.equal(item.get("status"),"pending_review");
  }
});

await check("#88 revision preserves published event and reaches existing applicants", async () => {
  const admin = await signedIn("admin-e2e-desktop@aizu-connect.local","admin123");
  const eventRef = db.doc("events/" + eventId);
  const revisionRef = db.doc("eventRevisions/" + eventId);
  const changedStart = Timestamp.fromMillis(future + 86400_000);
  await revisionRef.set({ ...base, createdBy: ownerId, status: "pending_review",
    baseRevision: 0, applicantCount: 0, title: "Revised event",
    startAt: changedStart, endAt: Timestamp.fromMillis(changedStart.toMillis()+3600_000),
    updatedAt: Timestamp.now(), location: "New location" });
  const request = async (action) => {
    const stamp = (await revisionRef.get()).get("updatedAt");
    return admin("adminManageResource",{action,targetId:eventId,requestId:randomUUID(),
      reason:"Valid test decision",expectedUpdatedAt:{seconds:stamp.seconds,nanoseconds:stamp.nanoseconds}});
  };
  assert.equal((await eventRef.get()).get("status"),"published");
  await request("request_event_revision");
  assert.equal((await revisionRef.get()).get("status"),"revision_required");
  assert.equal((await eventRef.get()).get("status"),"published");
  await revisionRef.update({status:"pending_review",updatedAt:Timestamp.now()});
  await request("approve_event");
  assert.equal((await eventRef.get()).get("title"),"Revised event");
  assert.equal((await eventRef.get()).get("applicantCount"),2);
  const record=db.doc("eventApplications/"+eventId+"_"+participant);
  const stop=Date.now()+20_000;
  while((await record.get()).get("eventRevision")!==1&&Date.now()<stop){
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  assert.equal((await record.get()).get("eventRevision"),1);
  assert.equal((await record.get()).get("eventStartAt").toMillis(),changedStart.toMillis());
  await withEvent(student,"respondToEventChange",{choice:"continue",revision:1});
  assert.equal((await record.get()).get("changeResponse"),"continue");
});

await check("#76 Web Push registration, per-category settings and device removal", async () => {
  const deviceId = randomUUID();
  const token = "local-test-device-" + randomUUID();
  await student("configureWebPush",{action:"register",deviceId,token,
    preferences:{confirmed:true,cancelled:false,important:true}});
  const initial=await student("configureWebPush",{action:"read",deviceId});
  assert.equal(initial.registered,true);
  assert.equal(initial.preferences.cancelled,false);
  await other("configureWebPush",{action:"remove",deviceId});
  assert.equal((await student("configureWebPush",{action:"read",deviceId})).registered,true);
  await student("configureWebPush",{action:"remove",deviceId});
  assert.equal((await student("configureWebPush",{action:"read",deviceId})).registered,false);
});

await check("#74 bulk approval rechecks all 51 submitted rows and skips a cancellation", async () => {
  const bid = "bulk-" + randomUUID();
  await db.doc("events/" + bid).set({ ...base, createdBy:ownerId,status:"published" });
  const batch=db.batch();
  const ids=Array.from({length:51},(_,i)=>bid+"_person_"+i);
  ids.forEach((id,i)=>batch.set(db.doc("eventApplications/"+id),{
    ...row("person_"+i,"pending"),id,eventId:bid,staffTest:true,
  }));
  await batch.commit();
  await db.doc("eventApplications/"+ids[49]).update({status:"cancelled"});
  const result=await owner("updateEventParticipants",{eventId:bid,ids,status:"confirmed"});
  assert.deepEqual(result,{updated:50,skipped:1});
  assert.equal((await db.doc("eventApplications/"+ids[49]).get()).get("status"),"cancelled");
});

await check("#75 the student can edit an answer before the deadline without altering capacity", async () => {
  const editId="edit-"+randomUUID();
  const applyRef=db.doc("events/"+editId);
  await applyRef.set({...base,createdBy:ownerId,status:"published",applicantCount:0,
    applicationDeadline:Timestamp.fromMillis(Date.now()+3600_000),startAt:Timestamp.fromMillis(future)});
  const details={eventId:editId,consentAccepted:true,participantMessage:"before",answers:[],requestId:randomUUID()};
  const original=await student("submitApplication",details);
  assert.equal(original.status,"pending");
  const result=await student("submitApplication",{...details,participantMessage:"after",editVersion:1,requestId:randomUUID()});
  assert.equal(result.status,"updated");
  const application=await db.doc("eventApplications/"+original.applicationId).get();
  assert.equal(application.get("participantMessage"),"after");
  assert.equal(application.get("status"),"pending");
  assert.equal((await applyRef.get()).get("applicantCount"),1);
  await applyRef.update({applicationDeadline:Timestamp.fromMillis(Date.now()-1)});
  await student("submitApplication",{...details,editVersion:2,requestId:randomUUID()},400);
  await waiting("submitApplication",{...details,requestId:randomUUID()},400);
});

await check("#89 capacity increases fill the existing line, including a second batch", async () => {
  const admin = await signedIn("admin-e2e-desktop@aizu-connect.local", "admin123");
  const id = "capacity-" + randomUUID();
  const event = db.doc("events/" + id);
  const eventData = {...base, createdBy: ownerId, applicantCount: 1, capacity: 1,
    startAt: Timestamp.fromMillis(future), endAt: Timestamp.fromMillis(future + 3600_000)};
  await event.set(eventData);
  const batch = db.batch();
  const applications = db.collection("eventApplications");
  for (let i = 1; i <= 53; i++) {
    const uid = "capacity-waiter-" + i;
    batch.create(applications.doc(id + "_" + uid), {
      ...row(uid, i === 2 ? "cancelled" : "waitlisted"),
      eventId: id, waitlistSequence: i, capacityHeld: false,
    });
  }
  await batch.commit();
  const stamp = Timestamp.now();
  await db.doc("eventRevisions/" + id).set({...eventData, status: "pending_review",
    updatedAt: stamp, baseRevision: 0, capacity: 54});
  const review = {action: "approve_event", targetId: id, requestId: randomUUID(),
    reason: "Regression test", expectedUpdatedAt: {seconds: stamp.seconds, nanoseconds: stamp.nanoseconds}};
  await admin("adminManageResource", review);
  const result = await other("submitApplication", {
    eventId: id, eventRevision: 1, consentAccepted: true, answers: [], requestId: randomUUID(),
  });
  await admin("adminManageResource", review);
  await eventually(async () => (await event.get()).get("applicantCount") === 54);
  assert.equal((await applications.doc(id + "_capacity-waiter-2").get()).get("status"), "cancelled");
  for (const i of [1, 51, 53]) {
    assert.equal((await applications.doc(id + "_capacity-waiter-" + i).get()).get("status"), "pending");
  }
  assert.equal((await applications.doc(result.applicationId).get()).get("status"), "pending");
});

await check("#90 harmless edits keep the last important answer and older triggers cannot roll back the schedule", async () => {
  const admin = await signedIn("admin-e2e-desktop@aizu-connect.local", "admin123");
  const event = db.doc("events/" + eventId);
  const proposal = db.doc("eventRevisions/" + eventId);
  const record = db.doc("eventApplications/" + eventId + "_" + participant);
  const stamp = Timestamp.now();
  await proposal.set({...((await event.get()).data()), baseRevision: 1,
    status: "pending_review", summary: "Updated description only", updatedAt: stamp});
  await admin("adminManageResource", {action: "approve_event", targetId: eventId,
    requestId: randomUUID(), reason: "Regression test",
    expectedUpdatedAt: {seconds: stamp.seconds, nanoseconds: stamp.nanoseconds}});
  await eventually(async () => (await record.get()).get("eventRevision") === 2);
  const changed = (await record.get()).data();
  assert.equal(changed.latestChangeImportant, true);
  assert.equal(changed.latestChangeRevision, 1);
  assert.equal(changed.changeResponse, "continue");
  assert.ok(changed.latestChangeSummary.some((line) => line.includes("New location")));
  await withEvent(student, "respondToEventChange", {choice: "continue", revision: 1});

  const newest = Timestamp.fromMillis(future + 4 * 86400_000);
  await event.update({revision: 4, latestImportantChangeRevision: 4});
  const makeChange = (revision, startAt) => ({
    eventId, revision, important: true, startAt, endAt: startAt,
    title: "Revision " + revision, changes: ["Revision " + revision], createdAt: Timestamp.now(),
  });
  const newerId = "newer-" + randomUUID();
  const olderId = "older-" + randomUUID();
  await db.doc("eventChanges/" + newerId).create(makeChange(4, newest));
  await eventually(async () => (await record.get()).get("eventRevision") === 4);
  await db.doc("eventChanges/" + olderId).create(makeChange(3, changed.eventStartAt));
  await eventually(async () => (await db.doc(
    "notifications/event_change_" + olderId + "_" + participant,
  ).get()).exists);
  const current = (await record.get()).data();
  assert.equal(current.eventStartAt.toMillis(), newest.toMillis());
  assert.equal(current.latestChangeRevision, 4);
  assert.deepEqual(current.latestChangeSummary, ["Revision 4"]);
  assert.equal(current.changeResponse, undefined);
});

await check("#91 shifting current and future dates preserves existing proposals", async () => {
  const seriesId = "review-series-" + randomUUID();
  const refs = [1, 2].map((i) => db.doc("events/" + seriesId + "_" + i));
  await Promise.all(refs.map((doc, i) => doc.set({...base, createdBy: ownerId, seriesId,
    seriesNumber: i + 1, revision: 0, startAt: Timestamp.fromMillis(future + i * 86400_000),
    endAt: Timestamp.fromMillis(future + i * 86400_000 + 3600_000),
  })));
  const proposals = refs.map((ref) => db.doc("eventRevisions/" + ref.id));
  await proposals[1].set({...((await refs[1].get()).data()), baseRevision: 0,
    status: "revision_required", location: "Proposed venue", summary: "Proposed summary",
  });
  const request = {action: "shift", eventId: refs[0].id, newStart: future + 3600_000};
  await owner("manageEventSeries", {...request, future: false});
  assert.equal((await proposals[1].get()).get("status"), "revision_required");
  const wholeSeries = {...request, future: true, requestId: randomUUID()};
  await owner("manageEventSeries", wholeSeries);
  // The second occurrence was approved while the client retried its request.
  const shifted = (await proposals[1].get()).get("startAt");
  await refs[1].update({startAt: shifted});
  assert.equal((await owner("manageEventSeries", wholeSeries)).count, 2);
  const proposal = (await proposals[1].get()).data();
  assert.equal(proposal.startAt.toMillis(), future + 86400_000 + 3600_000);
  assert.equal(proposal.location, "Proposed venue");
  assert.equal(proposal.summary, "Proposed summary");
  assert.equal((await refs[0].get()).get("startAt").toMillis(), future);
});

await check("#92 recruitment decline cannot contradict a confirmed application", async () => {
  const api = (call, action, data = {}, code = 200) =>
    call("eventQuestionnaires", {eventId, action, ...data}, code);
  await api(student, "recruitmentDecline", {}, 400);
  const status = await api(student, "recruitmentStatus");
  assert.equal(status.applicationStatus, "confirmed");
  assert.equal(status.declined, false);
  assert.equal((await api(owner, "recruitmentList")).applied, 2);
  // The student who declined while unregistered can apply later.
  await withEvent(other, "submitApplication", {
    consentAccepted: true, answers: [], eventRevision: 4, requestId: randomUUID(),
  });
  const afterApply = await api(other, "recruitmentStatus");
  assert.equal(afterApply.declined, false);
  assert.ok(["pending", "waitlisted"].includes(afterApply.applicationStatus));
});

await check("#94 paginated inquiries can find the oldest pending thread across equal timestamps", async () => {
  const id = "inquiries-" + randomUUID();
  const event = db.doc("events/" + id);
  await event.set({...base, createdBy: ownerId});
  const request = (data, call = owner) => call("eventContact", {action: "inquiries", eventId: id, ...data});
  assert.deepEqual(await request({}), {threads: [], next: null});
  const batch = db.batch();
  const stamp = Timestamp.now();
  for (let i = 0; i <= 100; i++) {
    batch.set(event.collection("contactInquiries").doc(String(i).padStart(3, "0")), {
      name: i === 0 ? "一番古い相談者" : "相談者", resolved: i !== 0, updatedAt: stamp,
    });
  }
  await batch.commit();
  const first = await request({});
  const second = await request({after: first.next, unresolved: true, search: "一番古い"});
  assert.equal(first.threads.length, 100);
  assert.equal(second.next, null);
  assert.deepEqual(second.threads.map(({updatedAt: _updatedAt, ...thread}) => thread),
    [{id: "000", name: "一番古い相談者", resolved: false}]);
  assert.deepEqual(await request({after: first.next}, student), {threads: [], next: null});
});

await check("#95 same-text retry is idempotent and edited messages require a new request", async () => {
  const send = (call, data, code = 200) =>
    call("eventContact", {eventId, action: "inquirySend", ...data}, code);
  for (const [call, targetId] of [[other, undefined], [owner, outsider]]) {
    const request = {targetId, requestId: randomUUID(), text: "Original"};
    await send(call, request);
    await send(call, request);
    await send(call, {...request, text: "Correction"}, 400);
    await send(call, {...request, text: "Correction", requestId: randomUUID()});
  }
  const history = await withEvent(other, "eventContact", {action: "inquiryHistory"});
  assert.deepEqual(history.slice(1).map(({text}) => text), [
    "Original", "Correction", "Original", "Correction",
  ]);
});

await check("#177 organizer opt-out takes precedence over the general invitation setting", async () => {
  const action = (call, params) => withEvent(call, "eventQuestionnaires", params);
  await action(other, {action: "recruitmentFollow", enabled: true});
  assert.equal((await action(other, {action: "recruitmentStatus"})).eligible, true);
  await other("eventQuestionnaires", {action: "recruitmentUnfollow", ownerId});
  assert.equal((await action(other, {action: "recruitmentStatus"})).eligible, false);
  assert.equal((await action(owner, {action: "recruitmentList"})).targets.includes(outsider), false);
  await action(other, {action: "recruitmentFollow", enabled: true});
  assert.equal((await action(other, {action: "recruitmentStatus"})).eligible, true);
});

await check("#166 #167 #171 poll creation retries, delivery totals and reminder deadlines", async () => {
  const action = (params, status) => owner("eventQuestionnaires", {eventId, ...params}, status);
  const preview = await action({action: "pollPreview"});
  const pollId = randomUUID();
  const create = {
    action: "pollCreate", pollId, title: "Retry test", audience: "confirmed",
    audienceRevision: preview.confirmed.revision, deadline: future,
    questions: [{label: "Feedback", kind: "text"}],
  };
  const first = await action(create);
  assert.ok(first.sent > 0);
  await action(create);
  const saved = await action({action: "pollGet", pollId});
  assert.equal(saved.initialCount, first.sent);
  assert.equal(saved.initialSent, first.sent);
  assert.equal(saved.pending, false);
  await action({action: "pollSetReminder", pollId, at: future - 60_000}, 400);
  await action({action: "pollSetReminder", pollId, at: future - 30 * 60_000});
  const scheduled = await action({action:"pollGet",pollId});
  assert.equal(scheduled.reminderAt, future - 30 * 60_000);
  await action({action:"pollSetReminder",pollId,at:null},409);
  await action({action:"pollSetReminder",pollId,at:null,revision:scheduled.reminderRevision});
  await action({action:"pollSetReminder",pollId,at:future-3600000,revision:scheduled.reminderRevision},409);
});

await check("#179 #182 due polls remain accessible past the first results page", async () => {
  const batch = db.batch();
  for (let i = 0; i < 32; i++) {
    batch.set(db.doc(`events/${eventId}/polls/paged-${i}`), {
      title: `Page test ${i}`, deadline: Timestamp.fromMillis(future - 60_000 + i),
      createdAt: Timestamp.now(), audience: "confirmed",
      questions: [{label: "Feedback", kind: "text", options: []}],
    });
  }
  await batch.commit();
  const tasks = await student("eventQuestionnaires", {action: "pendingPolls", eventIds: [eventId]});
  assert.ok(tasks.some(task => task.id === "paged-31"));
  const first = await withEvent(owner, "eventQuestionnaires", {action: "pollWorkloadPage"});
  assert.ok(first.next);
  const second = await withEvent(owner, "eventQuestionnaires", {action: "pollWorkloadPage", after: first.next});
  assert.ok(second.items.some(item => item.id === "paged-31"));
});

await check("#188 #190 personal notices and linked inquiries retain context", async () => {
  const personal = await withEvent(student, "eventContact", {action: "list", personal: true});
  assert.equal(personal.manager, false);
  const first = await withEvent(owner, "eventContact", {action: "inquiryPage", targetId: outsider});
  const messageId = first.replies[1].id;
  const focused = await withEvent(owner, "eventContact", {
    action: "inquiryPage", targetId: outsider, messageId,
  });
  assert.equal(focused.thread.id, outsider);
  assert.equal(focused.focus.id, messageId);
  assert.deepEqual(focused.replies.map(reply => reply.id), first.replies.map(reply => reply.id));
  assert.ok(focused.replies.every(reply => typeof reply.createdAt === "number"));
});

await check("#167 #168 #169 expired, postponed and partially delivered reminders", async () => {
  const { runPollReminders } = await import("../lib/callables/eventQuestionnaires.js");
  const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  const now = Date.now();
  const scheduledAt = Timestamp.fromMillis(now - 1000);
  const batch = db.batch();
  const seedReminder = (pollId, deadline, pendingDelivery, processed = []) => {
    const poll = db.doc(`events/${eventId}/polls/${pollId}`);
    const job = db.doc("pollReminderJobs/" + hash(eventId, pollId, "schedule"));
    batch.set(poll, {
      title: pollId, deadline: Timestamp.fromMillis(deadline),
      reminderAt: scheduledAt, audience: "confirmed",
      ...(pendingDelivery ? {pendingDelivery: ["initial-notification"]} : {}),
      questions: [{label: "Feedback", kind: "text", options: []}],
    });
    batch.set(job, {eventId, pollId, scheduledAt, plannedAt: scheduledAt,
      reservation: pollId, processed, sent: processed.length});
    return {poll, job};
  };
  const waitingJobs = Array.from({length: 25}, (_, i) =>
    seedReminder("waiting-" + i, future, true));
  const expired = seedReminder("expired", now - 1, false);
  const resumed = seedReminder("resumed", future, false, [hash(participant)]);
  await batch.commit();
  await runPollReminders(Timestamp.fromMillis(now));
  assert.equal((await expired.poll.get()).get("reminderResult"), "expired");
  assert.equal((await resumed.poll.get()).get("reminderCount"), 1);
  assert.equal((await resumed.job.get()).exists, false);
  const repeated = await db.collection("notifications").where("noticeId", "==", "resumed").get();
  assert.equal(repeated.size, 0);
  assert.ok((await waitingJobs[0].job.get()).get("scheduledAt").toMillis() > now);
});

async function eventually(condition) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  assert.ok(await condition(), "Timed out waiting for the Firestore trigger");
}

await db.terminate();
