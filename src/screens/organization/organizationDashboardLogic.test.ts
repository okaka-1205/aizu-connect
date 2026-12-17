import { Timestamp } from "firebase/firestore";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AizuEvent,
  EventApplication,
  NotificationItem,
} from "../../types/domain";
import {
  countUnreadChats,
  downloadParticipantReport,
  participantReport,
  filterOrganizationApplications,
  filterOrganizationEvents,
  summarizeApplicants,
} from "./organizationDashboardLogic";

describe("organization dashboard logic", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("counts all 51 rows and exports only the non-private answers by default", () => {
    const event={title:"集計",startAtLabel:"日時",capacity:60,applicantCount:51,
      applicationQuestions:[
        {id:"route",label:"送迎",type:"select",options:["希望する","希望しない"]},
        {id:"private",label:"配慮に関する質問",type:"text",containsSensitiveInfo:true},
      ],
    } as AizuEvent;
    const rows=Array.from({length:51},(_,n)=>({
      id:String(n),studentName:`参加者 ${n}`,
      status:n<10?"confirmed":"pending",
      answers:[
        {questionId:"route",label:"送迎",questionType:"select",questionOptions:["希望する","希望しない"],value:n<30?"希望する":n<50?"希望しない":""},
        {questionId:"private",label:"配慮に関する質問",value:"非公開の回答"},
      ],
      emergencyContact:"連絡先",
    })) as EventApplication[];
    const all=participantReport(event,rows);
    expect(all.rows).toHaveLength(51);
    expect(all.summary[0]?.counts).toEqual([["希望する",30],["希望しない",20]]);
    expect(all.summary[0]?.unanswered).toBe(1);
    expect(all.headers).not.toContain("配慮に関する質問");
    expect(all.rows.flat()).not.toContain("連絡先");
    expect(participantReport(event,rows.filter(row=>row.status==="confirmed")).rows).toHaveLength(10);
  });

  it("exports participant input as text in the actual CSV download", async () => {
    let exported: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      exported = blob as Blob;
      return "blob:local-report";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const click = vi.fn();
    vi.stubGlobal("document", { createElement: () => ({ click }) });
    downloadParticipantReport(
      {
        title: "地域交流",
        startAtLabel: "開催日時",
        capacity: 5,
        applicantCount: 1,
      } as AizuEvent,
      [
        {
          studentName: "+Participant",
          status: "pending",
          participantMessage: "=1+1",
          accessibilityNeeds: "@text",
          emergencyContact: "+81-1234",
          organizerNote: "-note",
        } as EventApplication,
      ],
      true,
    );
    const csv = await exported!.text();
    for (const value of [
      "+Participant",
      "=1+1",
      "@text",
      "+81-1234",
      "-note",
    ]) {
      expect(csv).toContain(`"\t${value}"`);
    }
    expect(csv).toContain('"地域交流"');
    expect(click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local-report");
  });
  it("keeps changed and deleted questions separate in the report and CSV", async () => {
    const event = {
      title: "交流会",
      applicationQuestions: [
        {id: "choice", label: "送迎希望", type: "select", options: ["あり", "なし"]},
        {id: "same-label", label: "送迎希望", type: "select", options: ["あり", "なし"]},
      ],
    } as AizuEvent;
    const makeAnswer = (questionId: string, label: string, questionOptions = ["あり", "なし"]) =>
      ({questionId, label, questionOptions, questionType: "select", value: "あり"} as const);
    const rows = [
      {studentName: "A", answers: [makeAnswer("choice", "昼食希望")]},
      {studentName: "B", answers: [makeAnswer("choice", "送迎希望"), makeAnswer("same-label", "送迎希望")]},
      {studentName: "C", answers: [makeAnswer("choice", "送迎希望", ["あり", "未定"]), makeAnswer("removed", "削除した質問")]},
    ] as EventApplication[];
    const current = participantReport(event, rows);
    expect(current.summary.map(({counts}) => counts[0]?.[1])).toEqual([1, 1]);
    const full = participantReport(event, rows, true);
    expect(full.summary.map(({counts}) => counts[0]?.[1])).toEqual([1, 1, 1, 1, 1]);
    expect(new Set(full.headers).size).toBe(full.headers.length);
    let exported: Blob | undefined;
    vi.stubGlobal("document", { createElement: () => ({ click: vi.fn() }) });
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      exported = blob as Blob;
      return "blob:test";
    });
    downloadParticipantReport(event, rows, true);
    expect(await exported!.text()).toContain('"昼食希望（変更前）"');
  });

  it("#125 #129–131 matches only known versions with unique, stable columns", () => {
    const event = {id:"event", applicationQuestions:[
      {id:"q",label:"参加者名",type:"select",options:["A","B"]},
      {id:"q2",label:"参加者名（2）",type:"checkbox"},
    ]} as AizuEvent;
    const old = {questionId:"q",label:"参加者名",value:"A"};
    const answer = {...old, questionType:"select", questionOptions:["A","B"]};
    const rows = [
      {studentId:"a",studentName:"同名",answers:[old]},
      {studentId:"b",studentName:"同名",answers:[answer]},
      {studentId:"c",answers:[{...answer,value:""}]},
      {studentId:"d",historicalAnswers:[{...answer,questionOptions:["A","C"]}]},
    ] as EventApplication[];
    const report = participantReport(event,rows,true);
    expect(report.uncertain).toBe(true);
    expect(report.summary[0]).toMatchObject({eligible:2,unanswered:1,counts:[["A",1],["B",0]]});
    expect(report.summary.every(s=>report.headers.includes(s.question.label))).toBe(true);
    expect(new Set(report.headers).size).toBe(report.headers.length);
    const key = report.headers.indexOf("受付番号");
    expect(new Set(report.rows.map(row=>row[key])).size).toBe(4);
    expect(participantReport(event,rows.slice(1)).rows[0]?.[key]).toBe(report.rows[1]?.[key]);
  });

  it("filters and orders events without mutating the source", () => {
    const events = [
      {
        id: "later",
        title: "地域交流",
        location: "会津若松市",
        organizationName: "地域団体",
        status: "published",
        startAt: Timestamp.fromMillis(4_000),
        createdAt: Timestamp.fromMillis(2_000),
      },
      {
        id: "sooner",
        title: "学生交流",
        location: "会津若松市",
        organizationName: "学生団体",
        status: "published",
        startAt: Timestamp.fromMillis(3_000),
        createdAt: Timestamp.fromMillis(1_000),
      },
    ] as AizuEvent[];

    expect(
      filterOrganizationEvents(events, "交流", "published", "date").map(
        (event) => event.id,
      ),
    ).toEqual(["sooner", "later"]);
    expect(events.map((event) => event.id)).toEqual(["later", "sooner"]);
  });

  it("summarizes applicants and unread chats", () => {
    const applications = [
      { studentName: "学生A", status: "pending" },
      { studentName: "学生B", status: "confirmed" },
      { studentName: "学生C", status: "confirmed" },
    ] as EventApplication[];
    const notifications = [
      { isRead: false, targetType: "chat", targetId: "room-a" },
      { isRead: false, targetType: "chat", targetId: "room-a" },
      { isRead: true, targetType: "chat", targetId: "room-a" },
    ] as NotificationItem[];

    expect(summarizeApplicants(applications)).toMatchObject({
      total: 3,
      pending: 1,
      confirmed: 2,
    });
    expect(
      filterOrganizationApplications(applications, "学生B", "confirmed"),
    ).toHaveLength(1);
    expect(countUnreadChats(notifications)).toEqual({ "room-a": 2 });
  });
});
