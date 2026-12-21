import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { createHash } from "node:crypto";
import ts from "typescript";
import { projectSuffix, projectVariant } from "./testVariants";
import {
  installEngagementFailures,
  failEngagementOperation,
  rejectEngagementOperation,
  clearEngagementFailure,
} from "./engagementTestHelpers";

const password = "password123";
const fixtureImage = path.resolve("src/assets/event-community.jpg");

async function installChatSendFailures(page: Page) {
  await page.route(
    /\/src\/repositories\/chatRepository\.ts(?:\?.*)?$/,
    async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const ast = ts.createSourceFile(
        "chatRepository.js",
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      );
      let initializer: ts.Expression | undefined;
      function visit(node: ts.Node) {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === "sendChatTextMessage"
        )
          initializer = node.initializer;
        ts.forEachChild(node, visit);
      }
      visit(ast);
      if (!initializer)
        throw new Error("Chat sender is unavailable for failure testing.");
      const replacement = `(...args) => {
      const mode = document.documentElement.dataset.chatSendFailure;
      if (mode) {
        delete document.documentElement.dataset.chatSendFailure;
        const error = new Error("送信エラーの復元確認 " + mode);
        if (mode === "deferred") {
          return new Promise((_, reject) => document.addEventListener("aizu-test:chat-send-error", () => reject(error), { once: true }));
        }
        return Promise.reject(error);
      }
      return (${initializer.getText(ast)})(...args);
    }`;
      await route.fulfill({
        response,
        body:
          source.slice(0, initializer.getStart(ast)) +
          replacement +
          source.slice(initializer.end),
      });
    },
  );
}

async function verifyChatDraftRecovery(
  page: Page,
  label: string,
  leaveAndReturn: () => Promise<void>,
) {
  const input = page.getByRole("textbox", { name: "全体チャットにメッセージを送る" });
  const send = page.getByRole("button", { name: "メッセージを送信" });
  const draft = `${label}の未送信の下書き`;
  await input.fill(draft);
  await leaveAndReturn();
  await expect(input).toHaveValue(draft);

  await page.evaluate(() => {
    document.documentElement.dataset.chatSendFailure = "immediate";
  });
  await send.click();
  await expect(page.getByRole("alert")).toContainText(
    "送信エラーの復元確認 immediate",
  );
  await expect(input).toHaveValue(draft);
  await expect(page.locator(".chat-message p", { hasText: draft })).toHaveCount(
    0,
  );

  await page.evaluate(() => {
    document.documentElement.dataset.chatSendFailure = "deferred";
  });
  await send.click();
  await expect(input).toHaveValue("");
  const back = page.getByRole("button", { name: "チャット一覧へ戻る" });
  const roomId = await page.locator('.conversation-item[aria-pressed="true"]').getAttribute("data-room-id");
  expect(roomId).toBeTruthy();
  const originatingRoom = page.locator(`.conversation-item[data-room-id="${roomId}"]`);
  const otherRoom = page.locator(`.conversation-item:not([data-room-id="${roomId}"])`).first();
  const switchRoom = async (original: boolean) => {
    if (await back.isVisible()) await back.click();
    await (original ? originatingRoom : otherRoom).click();
  };
  await switchRoom(false);
  await expect(input).toHaveValue("");
  const otherText = `${label}の別イベント専用`;
  await input.fill(otherText);
  await page.evaluate(() => document.dispatchEvent(new Event("aizu-test:chat-send-error")));
  await expect(page.getByRole("alert")).toContainText("送信エラーの復元確認 deferred");
  await expect(input).toHaveValue(otherText);
  await switchRoom(true);
  await expect(input).toHaveValue(draft);
  await switchRoom(false);
  await expect(input).toHaveValue(otherText);
  await switchRoom(true);
  await expect(input).toHaveValue(draft);
  await page.evaluate(() => {
    document.documentElement.dataset.chatSendFailure = "deferred";
  });
  await send.click();
  await expect(input).toHaveValue("");
  const nextDraft = `${label}の新しい下書き`;
  await input.fill(nextDraft);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("aizu-test:chat-send-error")),
  );
  await expect(page.getByRole("alert")).toContainText(
    "送信エラーの復元確認 deferred",
  );
  await expect(input).toHaveValue(nextDraft);
  await input.fill("");
  const closeNotice = page.getByRole("button", { name: "お知らせを閉じる" });
  if (await closeNotice.isVisible()) await closeNotice.click();
}

function studentEmail(projectName: string) {
  return `student-e2e-${projectSuffix(projectName)}@u-aizu.ac.jp`;
}

function organizationEmail(projectName: string) {
  return `org-e2e-${projectSuffix(projectName)}@example.com`;
}

function adminEmail(projectName: string) {
  return `admin-e2e-${projectSuffix(projectName)}@aizu-connect.local`;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeBrowserDownloadFilename(value: string) {
  return value.normalize("NFC").replace(/[ _]+/g, " ");
}

async function login(
  page: Page, email: string, userPassword = password, path: string | null = "/",
  verifyFirstSignIn = false,
) {
  if (path !== null) await page.goto(path);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  const loginHeading = page.getByRole("heading", { name: "ログイン" });
  const enterCredentials = async () => {
    await page.getByLabel("メールアドレス").fill(email);
    await page.getByLabel("パスワード", { exact: true }).fill(userPassword);
    await page.getByRole("button", { name: "ログインする" }).click();
  };
  if (verifyFirstSignIn) {
    const response = page.waitForResponse(reply =>
      reply.request().method() === "POST" && reply.url().includes("accounts:signInWithPassword"),
      {timeout: 15_000},
    );
    const [signIn] = await Promise.all([response, enterCredentials()]);
    expect(signIn.ok(), `Auth Emulatorのログイン応答 ${signIn.status()}`).toBe(true);
  } else {
    await enterCredentials();
  }
  await expect(loginHeading, "認証成功後にログイン画面を閉じる").toBeHidden({timeout: 20_000});
  const legalUpdateHeading = page.getByRole("heading", {
    name: "利用条件を更新しました",
  });
  if (await legalUpdateHeading.isVisible()) {
    await page.getByRole("checkbox", { name: /両文書に同意します/ }).check();
    await page
      .getByRole("checkbox", { name: /18歳以上です。または16歳・17歳/ })
      .check();
    const continueButton = page.getByRole("button", {
      name: "同意して利用を続ける",
    });
    try {
      await continueButton.click({ timeout: 3_000 });
    } catch (error) {
      if (await legalUpdateHeading.isVisible()) throw error;
    }
    await expect(legalUpdateHeading).toBeHidden();
  }
}

async function openSearch(page) {
  await page
    .getByRole("navigation", { name: "メインナビゲーション" })
    .getByRole("button", { name: "探す" })
    .click();
  await expect(
    page.getByRole("textbox", { name: "イベントを検索" }),
  ).toBeVisible();
}

async function expectNoHorizontalOverflow(page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        if (root.scrollWidth <= root.clientWidth) return "";
        const offenders = Array.from(
          document.querySelectorAll<HTMLElement>("body *"),
        )
          .map((element) => {
            const bounds = element.getBoundingClientRect();
            return {
              element:
                element.id ||
                element.className ||
                element.tagName.toLowerCase(),
              text: element.textContent
                ?.trim()
                .replace(/\s+/g, " ")
                .slice(0, 80),
              left: Math.round(bounds.left),
              right: Math.round(bounds.right),
              top: Math.round(bounds.top),
              width: Math.round(bounds.width),
            };
          })
          .filter(
            ({ left, right }) => left < -1 || right > root.clientWidth + 1,
          )
          .slice(0, 12);
        return JSON.stringify({
          clientWidth: root.clientWidth,
          scrollWidth: root.scrollWidth,
          offenders,
        });
      }),
    )
    .toBe("");
}

async function callEmulatedFunction(
  page: Page,
  functionName: string,
  data: Record<string, unknown>,
) {
  const projectId =
    process.env.VITE_FIREBASE_PROJECT_ID ?? "demo-aizu-connect-e2e";
  const port = process.env.VITE_FIREBASE_FUNCTIONS_EMULATOR_PORT ?? "5001";
  return page.evaluate(
    async ({
      projectId: browserProjectId,
      port: browserPort,
      name,
      payload,
    }) => {
      const { auth } = await import("/src/lib/firebase.ts");
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Authentication token is unavailable.");
      const response = await fetch(
        `http://127.0.0.1:${browserPort}/${browserProjectId}/asia-northeast1/${name}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ data: payload }),
        },
      );
      return {
        ok: response.ok,
        body: (await response.json()) as {
          result?: Record<string, unknown>;
          error?: { status?: string; message?: string };
        },
      };
    },
    { projectId, port, name: functionName, payload: data },
  );
}

async function readFirestoreDocument(pathname: string) {
  const projectId =
    process.env.VITE_FIREBASE_PROJECT_ID ?? "demo-aizu-connect-e2e";
  const port = process.env.VITE_FIREBASE_FIRESTORE_EMULATOR_PORT ?? "8080";
  const response = await fetch(
    `http://127.0.0.1:${port}/v1/projects/${projectId}/databases/(default)/documents/${pathname}`,
    { headers: { Authorization: "Bearer owner" } },
  );
  if (!response.ok)
    throw new Error(`Firestore read failed: ${response.status}`);
  return (await response.json()) as {
    fields?: Record<string, { stringValue?: string; integerValue?: string; timestampValue?:string; booleanValue?: boolean }>;
  };
}

async function firestoreDocumentExists(pathname: string) {
  try {
    await readFirestoreDocument(pathname);
    return true;
  } catch (error) {
    if (error instanceof Error && error.message === "Firestore read failed: 404") {
      return false;
    }
    throw error;
  }
}

async function writeFirestoreDocument(
  pathname: string,
  fields: Record<string, { stringValue?: string; integerValue?: string; timestampValue?: string; booleanValue?: boolean }>,
  updateFields?: string[],
) {
  const projectId =
    process.env.VITE_FIREBASE_PROJECT_ID ?? "demo-aizu-connect-e2e";
  const port = process.env.VITE_FIREBASE_FIRESTORE_EMULATOR_PORT ?? "8080";
  const updateMask = (updateFields ?? []).map(
    (field) => `updateMask.fieldPaths=${encodeURIComponent(field)}`,
  );
  const query = updateMask.length > 0 ? `?${updateMask.join("&")}` : "";
  const response = await fetch(
    `http://127.0.0.1:${port}/v1/projects/${projectId}/databases/(default)/documents/${pathname}${query}`,
    {
      method: "PATCH",
      headers: {
        Authorization: "Bearer owner",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fields }),
    },
  );
  if (!response.ok)
    throw new Error(`Firestore write failed: ${response.status}`);
}

async function deleteFirestoreDocument(pathname: string) {
  const projectId =
    process.env.VITE_FIREBASE_PROJECT_ID ?? "demo-aizu-connect-e2e";
  const port = process.env.VITE_FIREBASE_FIRESTORE_EMULATOR_PORT ?? "8080";
  const response = await fetch(
    `http://127.0.0.1:${port}/v1/projects/${projectId}/databases/(default)/documents/${pathname}`,
    { method: "DELETE", headers: { Authorization: "Bearer owner" } },
  );
  if (!response.ok)
    throw new Error(`Firestore delete failed: ${response.status}`);
}

async function confirmApplication(
  page,
  {
    waitlist = false,
    message = "E2Eから参加を希望します。",
  }: { waitlist?: boolean; message?: string } = {},
) {
  const title = waitlist ? "キャンセル待ちに登録" : "参加申請";
  await expect(page.getByRole("dialog", { name: title })).toBeVisible();
  const optional = page.locator(".application-optional > summary");
  if(await optional.isVisible()&&!(await page.getByLabel("主催者へのメッセージ（任意）").isVisible())){
    await optional.click();
  }
  await page.getByLabel("主催者へのメッセージ（任意）").fill(message);
  const next = page.getByRole("button", { name: "次へ", exact: true });
  for (let step = 0; step < 2 && await next.isVisible(); step++) {
    await next.click();
  }
  await page
    .getByRole("checkbox", {
      name: /イベント運営のため提供することに同意します/,
    })
    .check();
  await page
    .getByRole("button", {
      name: waitlist ? "キャンセル待ちに登録" : "参加申請を送信",
      exact: true,
    })
    .click();
}

test.describe("emulator-backed role flows", () => {
  test("recruitment link survives sign in and loads an event outside the first page", async ({page},testInfo)=>{
    await login(page,studentEmail(testInfo.project.name),password,"/?join=event-e2e-pagination-29");
    await expect(page.getByRole("dialog",{name:"E2E ページングイベント 30"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog",{name:"E2E ページングイベント 30"})).toBeHidden();
  });
  test("recruitment link opens even if the unread count fails", async ({page}, testInfo) => {
    let failedCount = false;
    await page.route("**/documents:runAggregationQuery*", async route => {
      if (route.request().method() !== "POST" ||
          !route.request().postData()?.includes("notifications")) return route.continue();
      failedCount = true;
      await route.abort("failed");
    });
    await login(page, studentEmail(testInfo.project.name), password, "/?join=event-e2e-pagination-29");
    await expect.poll(() => failedCount).toBe(true);
    await expect(page.getByRole("dialog", {name: "E2E ページングイベント 30"})).toBeVisible();
  });

  test("#232 measures first applications and returning through the invitation link", async ({page}, testInfo) => {
    testInfo.setTimeout(120_000);
    const baseline = process.env.AIZU_RECRUITMENT_BASELINE === "true";
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = "student-e2e-" + suffix;
    const {fields: base} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    const commerce = Object.fromEntries(Object.entries({
      commercialSellerName:"E2E主催",commercialSellerAddress:"会津若松市",
      commercialSellerPhone:"0242000000",commercialResponsiblePerson:"担当者",
      paymentMethod:"当日現金",paymentTiming:"受付時",additionalFees:"なし",
    }).map(([key,value])=>[key,{stringValue:value}]));
    const metrics = [];
    const fixtures: string[] = [];
    try {
      for (const variant of ["free","paid","question","waitlist"] as const) {
        const id = `join-journey-${variant}-${suffix}-${testInfo.retry}`;
        const title = "募集導線 " + id;
        const start = Date.now() + 90 * 86_400_000;
        const paid = variant === "paid";
        const waitlist = variant === "waitlist";
        const questions = variant === "question" ? [{
          mapValue:{fields:{id:{stringValue:"test-question"},label:{stringValue:"参加理由"},
            type:{stringValue:"text"},required:{booleanValue:true},
          }},
        }] : [];
        fixtures.push(`events/${id}`, `eventApplications/${id}_${studentId}`);
        await writeFirestoreDocument(`events/${id}`,{
          ...base,...(paid ? commerce : {}),
          title:{stringValue:title},feeType:{stringValue:paid ? "有料" : "無料"},
          feeAmount:{integerValue:paid ? "500" : "0"},
          startAt:{timestampValue:new Date(start).toISOString()},
          endAt:{timestampValue:new Date(start+3600000).toISOString()},
          applicantCount:{integerValue:waitlist ? "1" : "0"},
          capacity:{integerValue:waitlist ? "1" : "8"},
          applicationQuestions:{arrayValue:{values:questions}},
        } as Parameters<typeof writeFirestoreDocument>[1]);
        if (waitlist) {
          fixtures.push(`eventApplications/${id}_existing-${suffix}`);
          await writeFirestoreDocument(`eventApplications/${id}_existing-${suffix}`,{
            eventId:{stringValue:id},studentId:{stringValue:"existing-"+suffix},
            status:{stringValue:"confirmed"},organizationId:{stringValue:"org-e2e-"+suffix},
          });
        }
        const join = `/?join=${id}`;
        let operations = 0;
        const startMs = Date.now();
        if (variant === "free") {
          await login(page,studentEmail(testInfo.project.name),password,join);
          operations += 4;
        } else await page.goto(join);
        const details = page.getByRole("dialog",{name:title});
        const apply = details.getByRole("button",{name:waitlist ? "キャンセル待ちに登録する" : "このイベントに参加する"});
        await expect(apply).toBeVisible();
        await apply.click();
        operations++;
        const application = page.getByRole("dialog",{name:waitlist ? "キャンセル待ちに登録" : "参加申請"});
        const next = application.getByRole("button",{name:"次へ",exact:true});
        if (paid) await expect(application.getByText(/参加費 500/)).toBeVisible();
        if (await next.isVisible()) {
          await next.click();
          operations++;
        }
        if (variant === "question") {
          await application.getByRole("textbox",{name:"参加理由"}).fill("追加設問の回答");
          operations++;
        }
        if (await next.isVisible()) {
          await next.click();
          operations++;
        }
        await application.getByRole("checkbox",{name:/イベント運営のため提供することに同意します/}).check();
        operations++;
        await application.getByRole("button",{name:waitlist ? "キャンセル待ちに登録" : "参加申請を送信",exact:true}).click();
        operations++;
        await expect(application).toBeHidden();
        const activity = page.getByRole("navigation",{name:"メインナビゲーション"}).getByRole("button",{name:"活動",exact:true});
        if (baseline && !waitlist) {
          await activity.click();
          operations++;
        }
        const row = page.locator(".application-item").filter({hasText:title});
        await expect(row.getByText(waitlist ? "キャンセル待ち" : "主催者確認中",{exact:true})).toBeVisible();
        const firstMs = Date.now()-startMs;
        // Model organizer approval outside the timed student path.
        if (!waitlist) await writeFirestoreDocument(`eventApplications/${id}_${studentId}`,{
          status:{stringValue:"confirmed"},
        },["status"]);
        let returningOperations = 0;
        const checkedAgain = Date.now();
        await page.goto(join);
        if (baseline) {
          await expect(details).toBeVisible();
          await details.getByRole("button",{name:"閉じる",exact:true}).click();
          await activity.click();
          returningOperations += 2;
        }
        await expect(row.getByText(waitlist ? "キャンセル待ち" : "参加確定",{exact:true})).toBeVisible();
        if (!baseline) {
          expect(operations).toBe({ free: 7, paid: 4, question: 6, waitlist: 3 }[variant]);
          expect(returningOperations).toBe(0);
          await expect(details).toBeHidden();
        }
        metrics.push({variant,operations,firstMs,returningOperations,returningMs:Date.now()-checkedAgain});
      }
    } finally {
      await Promise.all(fixtures.map(deleteFirestoreDocument));
    }
    console.log("RECRUITMENT_METRICS " + JSON.stringify(metrics));
    await testInfo.attach("recruitment-metrics",{body:JSON.stringify(metrics,null,2),contentType:"application/json"});
  });

  test("#233 keeps application fields and actions reachable on short mobile screens", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `mobile-form-${suffix}-${testInfo.retry}`;
    const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    const title = "狭い画面での参加申請";
    await writeFirestoreDocument(`events/${eventId}`, {
      ...fields, title: {stringValue: title},
      startAt: {timestampValue: new Date(Date.now() + 90 * 86_400_000).toISOString()},
      applicationQuestions: {arrayValue: {values: [{
        mapValue: {fields: {
          id: {stringValue: "mobile-reason"}, label: {stringValue: "参加理由"},
          type: {stringValue: "textarea"}, required: {booleanValue: true},
        }},
      }]}},
    } as Parameters<typeof writeFirestoreDocument>[1]);
    await page.setViewportSize({width: 320, height: 568});
    await page.addInitScript(() => {
      let height = 0;
      const viewport = new EventTarget();
      Object.defineProperties(viewport, {
        height: { get: () => height || window.innerHeight },
        offsetTop: { get: () => 0 },
      });
      Object.defineProperty(window, "visualViewport", { value: viewport });
      window.addEventListener("resize", () => viewport.dispatchEvent(new Event("resize")));
      window.addEventListener("test:viewport-change", (event) => {
        height = (event as CustomEvent<number>).detail;
        viewport.dispatchEvent(new Event("resize"));
      });
    });
    const simulateKeyboard = (height: number) => page.evaluate(value => {
      window.dispatchEvent(new CustomEvent("test:viewport-change", {detail: value}));
    }, height);
    try {
      await login(page, studentEmail(testInfo.project.name), password, `/?join=${eventId}`);
      await page.getByRole("dialog", {name: title})
        .getByRole("button", {name: "このイベントに参加する"}).click();
      const dialog = page.getByRole("dialog", {name: "参加申請"});
      const next = dialog.getByRole("button", {name: "次へ", exact: true});
      expect((await next.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await next.click();
      await expect(dialog.getByRole("region", {name: "追加設問"})).toBeFocused();
      await page.keyboard.press("Tab");
      const answer = dialog.getByRole("textbox", {name: "参加理由"});
      await expect(answer).toBeFocused();
      await page.setViewportSize({width: 667, height: 360});
      await simulateKeyboard(250);
      await next.click();
      await expect(answer).toBeFocused();
      await expect(dialog.getByRole("alert")).toContainText("未入力の項目");
      const nextBox = await next.boundingBox();
      expect(nextBox).not.toBeNull();
      expect(nextBox!.y + nextBox!.height).toBeLessThanOrEqual(250);
      await answer.fill("入力を保ったまま確認へ進みます");
      await simulateKeyboard(0);
      await page.setViewportSize({width: 412, height: 760});
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await next.click();
      await expect(dialog.getByRole("region", {name: "送信前の確認"})).toBeFocused();
      await expect(dialog.getByText("参加理由：入力を保ったまま確認へ進みます")).toBeVisible();
      await dialog.getByRole("checkbox", {name: /イベント運営のため提供することに同意します/}).check();
      await dialog.getByRole("button", {name: "参加申請を送信", exact: true}).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator(".application-item").filter({hasText: title})).toBeVisible();
    } finally {
      await Promise.all([
        deleteFirestoreDocument(`events/${eventId}`),
        deleteFirestoreDocument(`eventApplications/${eventId}_student-e2e-${suffix}`),
      ]);
    }
  });

  test("#234 preserves the student's applications when disconnected", async ({page}, testInfo) => {
    await login(page, studentEmail(testInfo.project.name));
    const nav = page.getByRole("navigation", { name: "メインナビゲーション" });
    await nav.getByRole("button", {name: "活動", exact: true}).click();
    const studentRow = page.locator(".application-item").first();
    await expect(studentRow).toBeVisible();
    const retryStudent = page.getByRole("button", {name: /申込状況.*再試行/});
    await page.context().setOffline(true);
    try {
      await expect(page.getByRole("alert").filter({hasText: "申込状況を取得できませんでした"})).toBeVisible();
      await retryStudent.dispatchEvent("click");
      await expect(studentRow).toBeVisible();
      await expect(page.getByText("まだ参加予定はありません。")).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
    await expect(retryStudent).toBeHidden();
    await expect(studentRow).toBeVisible();
  });

  test("#234 preserves the organizer's participants when disconnected", async ({page}, testInfo) => {
    const variant = projectVariant(testInfo.project.name);
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name: /^イベント/}).click();
    const title = `E2E 参加者管理 ${variant}`;
    await page.getByRole("textbox", {name: "企画したイベントを検索"}).fill(title);
    await page.locator(".managed-event-row").filter({hasText: title}).getByRole("button", {name: new RegExp("^" + escapeRegExp(title))}).click();
    const participant = page.locator(".applicant-row").first();
    await expect(participant).toBeVisible();
    const retryParticipants = page.getByRole("button", {name: /参加者情報.*再試行/});
    await page.context().setOffline(true);
    try {
      await expect(page.getByRole("alert").filter({hasText: "参加者情報を取得できませんでした"})).toBeVisible();
      await retryParticipants.dispatchEvent("click");
      await expect(participant).toBeVisible();
      await expect(page.getByText("この活動にはまだ参加申請がありません。")).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
    await expect(retryParticipants).toBeHidden();
    await expect(participant).toBeVisible();
  });

  test("#236 keeps application and notification destinations scoped to the signed-in student", async ({page}, testInfo) => {
    testInfo.setTimeout(60_000);
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = `student-e2e-${suffix}`;
    const eventId = `session-journey-${suffix}-${testInfo.retry}`;
    const appId = `${eventId}_${studentId}`;
    const noticeId = `session-notice-${suffix}-${testInfo.retry}`;
    const title = "アカウント切替の開催変更";
    const changed = "集合場所が変更されました";
    const startAt = {timestampValue: new Date(Date.now() + 86_400_000).toISOString()};
    await writeFirestoreDocument(`eventApplications/${appId}`, {
      studentId: {stringValue: studentId}, eventId: {stringValue: eventId},
      eventTitle: {stringValue: title}, organizationName: {stringValue: "E2E"},
      eventStartAt: startAt, createdAt: {timestampValue: new Date().toISOString()},
      status: {stringValue: "confirmed"}, latestChangeImportant: {booleanValue: true},
      latestChangeSummary: {arrayValue: {values: [{stringValue: changed}]}},
    });
    await writeFirestoreDocument(`notifications/${noticeId}`, {
      recipientId: {stringValue: studentId}, targetId: {stringValue: appId},
      targetType: {stringValue: "application"}, title: {stringValue: title},
      body: {stringValue: changed}, isRead: {booleanValue: false},
      createdAt: {timestampValue: new Date().toISOString()},
    });
    await login(page, studentEmail(testInfo.project.name), password, `/?push=${noticeId}`);
    const row = page.locator(".application-item").filter({hasText: title});
    await expect(row.getByText(changed)).toBeVisible();
    expect(new URL(page.url()).searchParams.has("push")).toBe(false);

    const nav = page.getByRole("navigation", {name: "メインナビゲーション"});
    const open = (name: string) => nav.getByRole("button", {name, exact: true}).click();
    const logout = async () => {
      await nav.getByRole("button", {name: /^プロフィール/}).click();
      await page.getByRole("button", {name: "ログアウト", exact: true}).click();
    };
    await logout();
    await login(page, `student-late-${suffix}@u-aizu.ac.jp`, password, null);
    await expect(page.getByRole("button", {name: title + " · 開催変更に回答"})).toHaveCount(0);
    await open("活動");
    await expect(row).toHaveCount(0);

    await logout();
    await login(page, studentEmail(testInfo.project.name), password, null);
    await page.reload();
    const changedTask = page.getByRole("button", {name: new RegExp("^" + escapeRegExp(title + " · 開催変更に回答"))});
    await expect(changedTask).toBeVisible();
    await changedTask.click();
    await expect(row.getByText(changed)).toBeVisible();
  });

  test("#231 compares same-name sessions and restores the event list after returning", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    const title = "同名の開催回";
    const ids = [`list-first-${suffix}`,`list-second-${suffix}`];
    const stamp = (day: number) => ({timestampValue:new Date(Date.now()+day*86_400_000).toISOString()});
    try {
      for (const [index,id] of ids.entries()) {
        await writeFirestoreDocument(`events/${id}`, {
          ...fields,title:{stringValue:title},startAt:stamp(index + 91),endAt:stamp(index + 92),
          startAtLabel:{stringValue:index === 0 ? "第1回の開催日時" : "第2回の開催日時"},
          status:{stringValue:index === 0 ? "published" : "cancelled"},
          capacity:{integerValue:index === 0 ? "1" : "0"},createdAt:stamp(0),
        });
      }
      await page.route("**/getOrganizerEventCounts", route =>
        route.request().method() !== "POST" ? route.continue() : route.fulfill({
          json:{result:route.request().postDataJSON().data.eventIds.map((id: string) => ({
            id,confirmed:id === ids[0] ? 1 : 0,pending:0,
          }))},
        }));
      await login(page, organizationEmail(testInfo.project.name));
      await page.getByRole("button",{name:/^イベント/}).click();
      const search = page.getByRole("textbox",{name:"企画したイベントを検索"});
      await search.fill(title);
      const first = page.locator(".managed-event-row").filter({hasText:"第1回の開催日時"});
      const second = page.locator(".managed-event-row").filter({hasText:"第2回の開催日時"});
      await expect(first).toContainText("定員 1人 · 参加確定・出欠 1人 · 確認待ち 0人 · 満員");
      await expect(second).toContainText("定員 未設定");
      await expect(second.getByRole("button",{name:"受付へ",exact:true})).toHaveCount(0);
      const checkIn = first.getByRole("button",{name:"受付へ",exact:true});
      await checkIn.click();
      await expect(page.getByRole("navigation",{name:"イベント管理"}).getByRole("button",{name:"受付",exact:true}))
        .toHaveAttribute("aria-pressed","true");
      await expect(page.getByText("第1回の開催日時",{exact:false}).first()).toBeVisible();
      await page.getByRole("button",{name:"イベント一覧へ戻る"}).click();
      await expect(search).toHaveValue(title);
      await expect(checkIn).toBeFocused();
      await first.getByRole("button",{name:"連絡へ",exact:true}).click();
      await expect(page.getByRole("navigation",{name:"イベント管理"}).getByRole("button",{name:"連絡",exact:true}))
        .toHaveAttribute("aria-pressed","true");
    } finally {
      await Promise.all(ids.map(id => deleteFirestoreDocument(`events/${id}`)));
    }
  });

  test("#229 puts open deadlines and the next application before notification help", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = `student-e2e-${suffix}`;
    const eventId = `home-priority-${suffix}`;
    const title = "開催中のホーム優先確認";
    const confirmedApp = `eventApplications/${eventId}_${studentId}`;
    const clock = Date.now();
    const stamp = (offset: number) => ({timestampValue: new Date(clock + offset).toISOString()});
    await writeFirestoreDocument(confirmedApp, {
      studentId: {stringValue: studentId}, eventId: {stringValue: eventId},
      eventTitle: {stringValue: title}, organizationId: {stringValue: `org-e2e-${suffix}`},
      studentName: {stringValue: "テスト学生"}, organizationName: {stringValue: "テスト主催者"},
      status: {stringValue: "confirmed"}, createdAt: stamp(0),
      eventStartAt: stamp(-2 * 3_600_000), eventEndAt: stamp(3_600_000),
    });
    try {
      await page.route("**/eventQuestionnaires", route => {
        if (route.request().method() !== "POST" ||
          route.request().postDataJSON().data.action !== "pendingPolls") return route.continue();
        return route.fulfill({json:{result:[
          {id:"long", eventId, eventTitle:title, title:"後の締切", deadline:clock + 240_000},
          {id:"expired", eventId, eventTitle:title, title:"締切済み", deadline:clock - 60_000},
          {id:"soon", eventId, eventTitle:title, title:"先の締切", deadline:clock + 120_000},
        ]}});
      });
      await page.addInitScript(() => {
        if ("Notification" in window) Object.defineProperty(Notification, "permission", {get: () => "default"});
      });
      await page.setViewportSize({width: 390, height: 760});
      await login(page, studentEmail(testInfo.project.name));
      const tasks = page.getByRole("region", {name: "対応が必要なイベント"});
      const next = page.getByRole("region", {name: "次の参加予定"});
      await expect(tasks.getByRole("button", {name: /の締切/})).toHaveText([/先の締切/, /後の締切/]);
      await expect(tasks.getByText(/締切済み/)).toHaveCount(0);
      await expect(next.getByText("開催中", {exact:true})).toBeVisible();
      await expect(next.getByText(title, {exact:true})).toBeVisible();
      const firstThree = await page.locator(".home-page").evaluate(home =>
        [...home.children].slice(0, 3).map(child => child.getAttribute("aria-label") ?? child.textContent?.trim()),
      );
      expect(firstThree).toEqual(["対応が必要なイベント", "次の参加予定", expect.stringContaining("イベント・活動・地域を探す")]);
      await expect(page.getByRole("region", {name:"通知の使い方"})).toBeVisible();
      await next.getByRole("button", {name: /活動を見る/}).click();
      await expect(page.locator(".application-item").filter({hasText:title})).toBeVisible();
    } finally {
      await deleteFirestoreDocument(confirmedApp);
    }
  });

  test("#235 opens the appropriate management section from the organizer guide", async ({page}, testInfo) => {
    await login(page, organizationEmail(testInfo.project.name));
    const title = `E2E 追加募集イベント ${projectVariant(testInfo.project.name)}`;
    const guide = page.getByText("はじめてのイベント運営", {exact: true});
    for (const [button, section] of [
      ["募集用リンクとQRを開く", "概要"],
      ["追加アンケートを作成する", "回答"],
      ["対象別のお知らせ・問い合わせを開く", "連絡"],
      ["当日の受付を開く", "受付"],
      ["活動報告を作成する", "活動報告"],
    ]) {
      await guide.click();
      if (section === "連絡") {
        await expect(page.getByText(/送信前にイベント名・送信先・人数/)).toBeVisible();
      }
      await page.getByRole("button", {name: button, exact: true}).click();
      await page.getByRole("button", {name: new RegExp("^" + escapeRegExp(title))}).click();
      const management = page.getByRole("navigation", {name: "イベント管理"});
      await expect(management.getByRole("button", {name: section, exact: true}))
        .toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", {name: "イベントを変更", exact: true}).click();
      await page.getByRole("button", {name: "団体ホーム", exact: true}).click();
    }
  });

  test("#230 opens an unanswered inquiry and refreshes the organizer queue", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `event-e2e-open-${suffix}`;
    let replied = false;
    await page.route("**/eventContact", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      if (data.eventId !== eventId) {
        if (data.action !== "organizationTasks") return route.continue();
        return route.fulfill({json:{result:{waiting:[],next:null,checkInPending:null}}});
      }
      const thread = {id:"queue-student",name:"返信を待つ学生",resolved:false};
      if (data.action === "organizationTasks") {
        return route.fulfill({json:{result:{
          waiting:replied ? [] : [{...thread,updatedAt:Date.now()}],next:null,checkInPending:3,
        }}});
      }
      if (data.action === "inquiries") {
        return route.fulfill({json:{result:{threads:[thread],next:null}}});
      }
      if (data.action === "inquiryPage") {
        expect(data.targetId).toBe(thread.id);
        return route.fulfill({json:{result:{
          title:"対応待ちの企画",thread,replies:[],focus:null,next:null,nextNewer:null,
        }}});
      }
      if (data.action === "inquirySend") {
        replied = true;
        return route.fulfill({json:{result:{ok:true}}});
      }
      return route.continue();
    });
    await login(page, organizationEmail(testInfo.project.name));
    const {fields} = await readFirestoreDocument(`events/${eventId}`);
    const start = fields?.startAt?.timestampValue;
    if (!start) throw new Error("The check-in fixture needs a start time.");
    await page.clock.setFixedTime(new Date(start));
    await page.getByText("未返信の問い合わせと受付待ち", {exact:true}).click();
    const inquiry = page.getByRole("button", {name:/返信を待つ学生/});
    await inquiry.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", {name:"問い合わせ内容"}).fill("主催者からの返信");
    await dialog.getByRole("button", {name:"送信",exact:true}).click();
    await expect(dialog.getByText("送信しました。", {exact:true})).toBeVisible();
    await dialog.getByRole("button", {name:"閉じる",exact:true}).click();
    await expect(inquiry).toHaveCount(0);
    await page.getByRole("button", {name:/受付待ち 3人/}).click();
    await expect(page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"受付",exact:true}))
      .toHaveAttribute("aria-pressed","true");
  });

  test("#314 shows an unavailable participant count separately from zero", async ({page}, testInfo) => {
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name: /^イベント/}).click();
    const title = `E2E 参加者管理 ${projectVariant(testInfo.project.name)}`;
    await page.getByRole("textbox", {name: "企画したイベントを検索"}).fill(title);
    const row = page.locator(".managed-event-row").filter({hasText: title});
    const open = row.getByRole("button", {name: new RegExp("^" + escapeRegExp(title))});
    await expect(open).toBeVisible();
    await page.context().setOffline(true);
    try {
      await open.dispatchEvent("click");
      await page.getByRole("navigation", {name: "イベント管理"})
        .getByRole("button", {name: "概要", exact: true}).dispatchEvent("click");
      await expect(page.getByRole("alert").filter({hasText: "参加人数を取得できませんでした。"})).toBeVisible();
      await expect(page.getByText("参加確定 0人 · 確認待ち 0人", {exact:true})).toHaveCount(0);
      await page.getByRole("button", {name: /参加人数.*再試行/}).dispatchEvent("click");
    } finally {
      await page.context().setOffline(false);
    }
    await expect(page.getByText(/参加確定 \d+人 · 確認待ち \d+人/)).toBeVisible();
  });

  test("#315 refreshes the organizer home as check-in opens and closes", async ({page}, testInfo) => {
    const eventId = `event-e2e-open-${projectSuffix(testInfo.project.name)}`;
    const {fields} = await readFirestoreDocument(`events/${eventId}`);
    const startAt = fields?.startAt?.timestampValue;
    if (!startAt) throw new Error("The check-in fixture needs a start time.");
    const start = Date.parse(startAt);
    const end = fields.endAt?.timestampValue ? Date.parse(fields.endAt.timestampValue) : start + 12 * 3600_000;
    const opensAt = start - 3 * 3600_000;
    const closesAt = Math.max(start, end) + 24 * 3600_000;
    let calls = 0;
    let open = false;
    await page.route("**/eventContact", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      if (data.action !== "organizationTasks") return route.continue();
      if (data.eventId === eventId) calls++;
      const checkInPending = data.eventId === eventId && open ? 3 : null;
      return route.fulfill({json: {result: {waiting: [], next: null, checkInPending}}});
    });
    await login(page, organizationEmail(testInfo.project.name));
    await page.clock.install({time: opensAt - 60_000});
    await page.getByText("未返信の問い合わせと受付待ち", {exact:true}).click();
    await expect.poll(() => calls).toBeGreaterThan(0);
    const checkIn = page.getByRole("button", {name: /受付待ち 3人/});
    await expect(checkIn).toHaveCount(0);
    open = true;
    await page.clock.fastForward(61_000);
    await expect(checkIn).toBeVisible();
    await page.clock.fastForward(closesAt - opensAt);
    await expect(checkIn).toHaveCount(0);
  });

  test("#228 displays creation counts separately from acknowledgements", async ({page}, testInfo) => {
    const title = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
    await page.route("**/listEventDeliveryHistory", route => route.request().method() !== "POST"
      ? route.continue() : route.fulfill({json:{result:{canOpen:true,next:null,items:[{
        id:"history",kind:"notice",resourceId:"notice-test",audience:"confirmed",
        planned:3,sent:2,state:"retrying",confirmed:1,createdAt:Date.now(),title:null,
      }]}}}));
    await page.route("**/eventContact", async route => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().postDataJSON().data.noticeId).toBe("notice-test");
      return route.fulfill({json:{result:{
        title,manager:true,history:[{id:"notice-test",text:"対象のお知らせ",audience:"confirmed"}],
      }}});
    });
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name:/^イベント/}).click();
    await page.getByRole("textbox", {name:"企画したイベントを検索"}).fill(title);
    await page.getByRole("button", {name:new RegExp(escapeRegExp(title)+" .* 公開中")}).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"概要",exact:true}).click();
    await page.getByText("配信履歴", {exact:true}).click();
    await expect(page.getByText("通知作成 2件 / 処理対象 3人 · 送信処理でエラー")).toBeVisible();
    await expect(page.getByText("元のお知らせの確認 1件")).toBeVisible();
    await page.getByRole("button", {name:"お知らせを開く"}).click();
    await expect(page.getByRole("dialog").getByText("対象のお知らせ")).toBeVisible();
  });

  test("#227 previews opted-in attendees and discards a late response from the prior source", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const title = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
    const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    const toStamp = (delta: number) => ({timestampValue:new Date(Date.now() + delta).toISOString()});
    const sourceA = `past-a-${suffix}`;
    const sourceB = `past-b-${suffix}`;
    for (const sourceId of [sourceA, sourceB]) {
      await writeFirestoreDocument(`events/${sourceId}`, {
        ...fields,title:{stringValue:sourceId},createdAt:toStamp(0),
        startAt:toStamp(-172_800_000),endAt:toStamp(-86_400_000),
      });
    }
    const deferred = Promise.withResolvers<void>();
    let started = false;
    await page.route("**/eventQuestionnaires", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const request = route.request().postDataJSON().data;
      if (request.action !== "recruitmentPastAttendees") return route.continue();
      if (request.sourceId === sourceA) {
        started = true;
        await deferred.promise;
      }
      return route.fulfill({json:{result:{
        sourceId:request.sourceId, next:null, excluded:2,
        candidates:request.sourceId === sourceA ? [{name:"古い参照元",id:"old"}]
          : [{name:"重複する学生",id:"existing"},{name:"追加する学生",id:"new"}],
      }}});
    });
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name:/^イベント/}).click();
    await page.getByRole("textbox", {name:"企画したイベントを検索"}).fill(title);
    await page.getByRole("button", {name:new RegExp(escapeRegExp(title)+" .* 公開中")}).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"回答",exact:true}).click();
    await page.getByText("募集対象と未回答者への案内", {exact:true}).click();
    await page.getByText("過去の出席者から追加", {exact:true}).click();
    const source = page.getByRole("combobox", {name:"出席者の参照元"});
    await source.selectOption(sourceA);
    await page.getByRole("button", {name:"出席者候補を読み込む"}).click();
    await expect.poll(() => started).toBe(true);
    await source.selectOption(sourceB);
    await page.getByRole("button", {name:"出席者候補を読み込む"}).click();
    deferred.resolve();
    await expect(page.getByRole("checkbox", {name:/古い参照元/})).toHaveCount(0);
    const input = page.getByRole("textbox", {name:/募集案内用ID/});
    await input.fill(["existing", ...Array.from({length:99},(_, i) => "id-" + i)].join("\n"));
    await expect(page.getByRole("checkbox", {name:/重複する学生/})).toBeDisabled();
    await page.getByRole("checkbox", {name:/追加する学生/}).check();
    page.once("dialog", dialog => dialog.dismiss());
    await source.selectOption(sourceA);
    await expect(source).toHaveValue(sourceB);
    await expect(page.getByRole("checkbox", {name:/追加する学生/})).toBeChecked();
    const add = page.getByRole("button", {name:"選んだ人を募集対象に追加"});
    await expect(add).toBeDisabled();
    await expect(page.getByText(/除外 2件・名簿と重複 1人/)).toBeVisible();
    await input.fill("existing");
    await add.click();
    await expect(input).toHaveValue("existing\nnew");
  });

  test("#226 reuses organizer question templates in both editors", async ({ page }, testInfo) => {
    testInfo.setTimeout(60_000);
    await login(page, organizationEmail(testInfo.project.name));
    const nav = page.getByRole("navigation", {name:"企画管理メニュー"});
    await nav.getByRole("button", {name:/^企画作成/}).click();
    await page.getByRole("button", {name:"質問を追加",exact:true}).click();
    await page.getByRole("textbox", {name:"申込質問1",exact:true}).fill("健康上の配慮");
    await page.getByRole("checkbox", {name:/健康・障害等/}).check();
    const panel = page.locator(".question-templates:visible");
    await panel.getByText("保存した設問テンプレート", {exact:true}).click();
    const name = panel.getByRole("textbox", {name:"テンプレート名"});
    await name.fill(`申込 ${testInfo.retry}`);
    await name.press("Enter");
    await expect(name).toBeFocused();
    await panel.getByRole("button", {name:"現在の設問を新規保存"}).click();
    await expect(panel.getByRole("status")).toHaveText("テンプレートを保存しました。");
    await expect(panel.getByRole("listitem")).toContainText("健康上の配慮");
    await panel.getByRole("button", {name:"現在の設問を新規保存"}).click();
    await expect(panel.getByRole("alert")).toContainText("同じ名前");
    await panel.getByRole("button", {name:"現在の設問に追加"}).click();
    await expect(page.getByRole("textbox", {name:"申込質問2",exact:true})).toHaveValue("健康上の配慮");
    await expect(page.getByRole("checkbox", {name:/健康・障害等/}).last()).toBeChecked();
    page.once("dialog", dialog => dialog.accept());
    await panel.getByRole("button", {name:"現在の設問を置き換え"}).click();
    await expect(page.getByRole("textbox", {name:"申込質問2",exact:true})).toHaveCount(0);

    const title = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
    await page.getByRole("button", {name:"ダッシュボードのホームへ戻る"}).click();
    await nav.getByRole("button", {name:/^イベント/}).click();
    await page.getByRole("textbox", {name:"企画したイベントを検索"}).fill(title);
    await page.getByRole("button", {name:new RegExp(escapeRegExp(title)+" .* 公開中")}).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"回答",exact:true}).click();
    const polls = page.getByRole("region", {name:"募集案内と追加アンケート"});
    await polls.getByText("追加アンケートを作成", {exact:true}).click();
    await polls.getByRole("textbox", {name:"設問",exact:true}).fill("参加可能な日");
    await polls.getByRole("textbox", {name:/^選択肢/}).fill("月曜日\n水曜日");
    await panel.getByText("保存した設問テンプレート", {exact:true}).click();
    await polls.getByRole("button", {name:"設問を追加",exact:true}).click();
    await name.fill(`日程 ${testInfo.retry}`);
    await panel.getByRole("button", {name:"現在の設問を新規保存"}).click();
    await expect(panel.getByRole("status")).toHaveText("テンプレートを保存しました。");
    await expect(panel.getByRole("listitem")).toHaveCount(1);
    await polls.getByRole("button", {name:"この設問を削除"}).last().click();
    await polls.getByRole("textbox", {name:"設問",exact:true}).fill("編集中の設問");
    page.once("dialog", dialog => dialog.dismiss());
    await panel.getByRole("button", {name:"現在の設問を置き換え"}).click();
    await expect(polls.getByRole("textbox", {name:"設問",exact:true})).toHaveValue("編集中の設問");
    page.once("dialog", dialog => dialog.accept());
    await panel.getByRole("button", {name:"現在の設問を置き換え"}).click();
    await expect(polls.getByRole("textbox", {name:"設問",exact:true})).toHaveValue("参加可能な日");
    await expect(polls.getByRole("textbox", {name:/^選択肢/})).toHaveValue("月曜日\n水曜日");
    page.once("dialog", dialog => dialog.accept());
    const [deleted] = await Promise.all([
      page.waitForResponse(response => {
        const request = response.request();
        return request.method() === "POST" && response.url().endsWith("/manageQuestionTemplates") &&
          request.postDataJSON()?.data?.action === "delete";
      }, {timeout:25_000}),
      panel.getByRole("button", {name:"テンプレートを削除"}).click(),
    ]);
    expect(deleted.ok(), `テンプレート削除の応答 ${deleted.status()}`).toBe(true);
    await expect(panel.getByRole("status")).toHaveText("テンプレートを削除しました。");
  });

  test("#223 #224 displays and updates the saved notification channels", async ({ page }, testInfo) => {
    const address = "verified@example.test";
    const reload = Promise.withResolvers<void>();
    let conflict = false;
    let settings = {revision:null,available:true,address,confirmed:false,cancelled:false};
    await page.route("**/configureEventEmail", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const request = route.request().postDataJSON().data;
      if (request.action === "save") {
        if (conflict) return route.fulfill({status:409,json:{error:{status:"ABORTED",message:"conflict"}}});
        expect(request.address).toBe(address);
        settings = {...settings,confirmed:request.confirmed,cancelled:request.cancelled};
      }
      if (conflict) await reload.promise;
      return route.fulfill({json:{result:settings}});
    });
    await login(page, studentEmail(testInfo.project.name));
    await page.getByRole("navigation", {name:"メインナビゲーション"})
      .getByRole("button", {name:"プロフィール"}).click();
    await page.getByRole("button", {name:"通知設定",exact:true}).click();
    const summary = page.getByRole("table");
    const row = summary.getByRole("row").filter({has:page.getByRole("rowheader",{name:"参加確定",exact:true})});
    await expect(row.getByRole("cell")).toHaveText(["オン","非対応","オフ"]);
    await page.getByRole("checkbox", {name:"参加が確定したとき"}).check();
    await expect(row.getByRole("cell")).toHaveText(["オン","非対応","オフ"]);
    const toggle = page.getByRole("button", {name:"通知設定",exact:true});
    await expect(page.getByText("メール通知に未保存の変更があります。")).toBeVisible();
    await toggle.click();
    await toggle.click();
    const tabs = page.getByRole("navigation", {name:"メインナビゲーション"});
    await tabs.getByRole("button", {name:"ホーム"}).click();
    await tabs.getByRole("button", {name:"プロフィール"}).click();
    await expect(page.getByRole("checkbox", {name:"参加が確定したとき"})).toBeChecked();
    const save = page.getByRole("button", {name:"メール通知設定を保存"});
    await save.click();
    await expect(row.getByRole("cell")).toHaveText(["オン","非対応","オン"]);
    await page.getByRole("checkbox", {name:"参加が確定したとき"}).uncheck();
    await save.click();
    await expect(row.getByRole("cell")).toHaveText(["オン","非対応","オフ"]);
    conflict = true;
    const confirmed = page.getByRole("checkbox", {name:"参加が確定したとき"});
    await confirmed.check();
    await save.click();
    const reloadSettings = page.getByRole("button", {name:"設定を再取得",exact:true});
    page.once("dialog", dialog => dialog.dismiss());
    await reloadSettings.click();
    await expect(confirmed).toBeChecked();
    await expect(save).toBeEnabled();
    page.once("dialog", dialog => dialog.accept());
    await reloadSettings.click();
    await expect(confirmed).toBeDisabled();
    await expect(save).toBeDisabled();
    reload.resolve();
    await expect(confirmed).toBeEnabled();
    await expect(confirmed).not.toBeChecked();
    await expectNoHorizontalOverflow(page);
  });

  test("student can enter the product and navigate core tabs", async ({
    page,
  }, testInfo) => {
    await installChatSendFailures(page);
    testInfo.setTimeout(90_000);
    const suffix = projectSuffix(testInfo.project.name);
    await login(page, studentEmail(testInfo.project.name));
    const nav = page.getByRole("navigation", { name: "メインナビゲーション" });

    await expect(
      page.getByRole("heading", { name: "おすすめのイベント" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "E2E ページングイベント 01" }).first(),
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole("heading", { name: "おすすめのイベント" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "ログインする" }),
    ).toBeHidden();

    await expect(nav.getByRole("button", { name: "ホーム" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      nav.getByRole("button", { name: "活動", exact: true }).locator("b"),
    ).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    await openSearch(page);
    await expect(
      page.getByRole("heading", { name: "イベントを探す" }),
    ).toBeVisible();
    const filterTrigger = page.getByRole("button", { name: "絞り込み" });
    await expect(filterTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByLabel("曜日で絞り込む")).toBeHidden();
    await filterTrigger.click();
    await expect(filterTrigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByLabel("曜日で絞り込む")).toBeVisible();
    await filterTrigger.click();
    const searchInput = page.getByRole("textbox", { name: "イベントを検索" });
    await searchInput.click();
    await expect(searchInput).toBeFocused();
    await searchInput.fill("存在しない活動");
    await expect(
      page.getByRole("heading", {
        name: /読み込み済みの範囲に一致するイベントはありません|条件に合うイベントが見つかりません/,
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: "条件をリセット" }).click();
    await expect(searchInput).toHaveValue("");
    await searchInput.fill("E2E 地域交流会");

    await page
      .getByRole("button", { name: "E2E 地域交流会の詳細を見る" })
      .first()
      .click();
    await expect(
      page.getByRole("dialog", { name: "E2E 地域交流会" }),
    ).toBeVisible();
    await expect(page.getByText("このイベントでできること")).toBeVisible();
    await expect(page.getByText("地域の人とつながる")).toBeVisible();
    await expect(
      page
        .getByRole("dialog", { name: "E2E 地域交流会" })
        .getByText("初参加歓迎", { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "E2E 地域交流会" }),
    ).toBeHidden();
    await page.getByRole("button", { name: "ホームへ戻る" }).first().click();
    await expect(
      page.getByRole("heading", { name: "おすすめのイベント" }),
    ).toBeVisible();

    await nav.getByRole("button", { name: /^活動/ }).click();
    await expect(
      page.getByRole("heading", { name: "参加履歴", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "活動証明" }).click();
    await expect(page.getByText("証明済み活動")).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: `${new Date().getFullYear()}年`,
      }),
    ).toBeVisible();
    await expect(page.locator(".certificate-id")).toContainText(
      `活動証明AC-app-e2e-${suffix}`,
    );
    await page.getByRole("button", { name: "参加予定" }).click();
    await expect(page.getByText("主催者確認中").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const applicationItem = page
      .locator(".application-item")
      .filter({ hasText: "E2E 地域交流会" });
    await expect(
      applicationItem.getByRole("button", { name: "詳細を見る" }),
    ).toBeVisible();
    await expect(
      applicationItem.getByRole("button", { name: "連絡を見る" }),
    ).toBeVisible();
    await applicationItem.getByRole("button", { name: "キャンセル" }).click();
    await expect(
      page.getByRole("alertdialog", {
        name: "参加申請をキャンセルしますか？",
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();

    await applicationItem.getByRole("button", { name: "詳細を見る" }).click();
    await expect(
      page.getByRole("dialog", { name: "E2E 地域交流会" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await nav.getByRole("button", { name: /^活動/ }).click();
    await page
      .locator(".application-item")
      .filter({ hasText: "E2E 地域交流会" })
      .getByRole("button", { name: "連絡を見る" })
      .click();
    await expect(
      page.locator("p", { hasText: "E2E 初期メッセージ" }),
    ).toBeVisible();
    await verifyChatDraftRecovery(page, `学生 ${suffix}`, async () => {
      await nav.getByRole("button", { name: /^活動/ }).click();
      await nav.getByRole("button", { name: /^メッセージ/ }).click();
    });
    const studentMessage = `学生からの送信 ${suffix}-${testInfo.retry}`;
    await page
      .getByRole("textbox", { name: "全体チャットにメッセージを送る" })
      .fill(studentMessage);
    await page.getByRole("button", { name: "メッセージを送信" }).click();
    await expect(
      page.locator(".chat-message p", { hasText: studentMessage }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "全体チャットにメッセージを送る" }),
    ).toHaveValue("");
    const attachmentName = `e2e-note-${suffix}-${testInfo.retry}.txt`;
    const uploadResponse = page.waitForResponse(response =>
      response.request().method() === "POST" && response.url().endsWith("/sendChatAttachment"),
      { timeout: 25_000 },
    );
    await expect(page.locator(".chat-composer input[type=file]")).toBeEnabled();
    const [upload] = await Promise.all([
      uploadResponse,
      page.locator(".chat-composer input[type=file]").setInputFiles({
        name: attachmentName,
        mimeType: "text/plain",
        buffer: Buffer.from("Aizu Connect attachment test"),
      }),
    ]);
    expect(upload.ok(), `添付の送信応答 ${upload.status()}`).toBe(true);
    const attachment = page.getByRole("link", { name: attachmentName, exact: true });
    try {
      await expect(attachment).toBeVisible();
    } catch {
      await nav.getByRole("button", { name: /^活動/ }).click();
      await nav.getByRole("button", { name: /^メッセージ/ }).click();
      await expect(attachment).toBeVisible();
    }
    const muteButton = page.getByRole("button", {
      name: "このチャットの通知をオフにする",
    });
    const unmuteButton = page.getByRole("button", {
      name: "このチャットの通知をオンにする",
    });
    await expect(
      page.getByRole("button", {
        name: /このチャットの通知を(オフ|オン)にする/,
      }),
    ).toBeVisible();
    if (await muteButton.isVisible()) {
      await muteButton.click();
      await expect(unmuteButton).toBeVisible();
    } else {
      await unmuteButton.click();
      await expect(muteButton).toBeVisible();
    }
    await expectNoHorizontalOverflow(page);

    await nav.getByRole("button", { name: "プロフィール" }).click();
    await expect(page.getByText("通知設定")).toBeVisible();
    await page
      .getByRole("button", {
        name: "ログアウト", exact: true,
      })
      .click();
    await expect(page.getByRole("heading", { name: "ログイン" })).toBeVisible();
    await expect(page.getByLabel("メールアドレス")).toHaveValue("");
    await expect(page.getByLabel("パスワード", { exact: true })).toHaveValue(
      "",
    );
    await expect(
      page.getByText("ログインしました。活動を探しにいきましょう。"),
    ).toBeHidden();
  });

  test("login persistence survives reopening the site", async ({
    page,
  }, testInfo) => {
    await login(page, studentEmail(testInfo.project.name));
    const reopenedPage = await page.context().newPage();
    await page.close();
    await reopenedPage.goto("/");

    await expect(
      reopenedPage.getByRole("heading", { name: "おすすめのイベント" }),
    ).toBeVisible();
    await expect(
      reopenedPage.getByRole("button", { name: "ログインする" }),
    ).toBeHidden();
    await expectNoHorizontalOverflow(reopenedPage);
  });

  test("student can load events beyond the first search page", async ({
    page,
  }, testInfo) => {
    await login(page, studentEmail(testInfo.project.name));
    await openSearch(page);

    const pagingEvents = page.getByRole("button", {
      name: /E2E ページングイベント \d+の詳細を見る/,
    });
    await expect.poll(() => pagingEvents.count()).toBeGreaterThan(0);
    const initialEventCount = await pagingEvents.count();
    expect(initialEventCount).toBeLessThan(30);
    await page.getByRole("button", { name: "さらに24件を読み込む" }).click();
    await expect(page.locator(".result-count > span")).toHaveText("48件");
    await expect(pagingEvents).toHaveCount(initialEventCount);
    const lastSeededEvent = page.getByRole("button", {
      name: "E2E ページングイベント 30の詳細を見る",
    });
    const nextResultPage = page.getByRole("button", { name: "次のページ", exact: true });
    for (let pageIndex = 0; pageIndex < 8 && !(await lastSeededEvent.isVisible()); pageIndex++) {
      if (!(await nextResultPage.isEnabled())) break;
      await nextResultPage.click();
    }
    await expect(lastSeededEvent).toBeVisible();
    const titles = (await page.locator(".event-card h3").allTextContents()).sort();
    await page.locator("summary").filter({ hasText: "表示方法" }).click();
    await page.getByRole("button", { name: "日付別表示", exact: true }).click();
    await expect(page.locator(".calendar-event-groups")).toBeVisible();
    await expect(
      page.locator(".calendar-event-groups > section > h3").first(),
    ).toHaveText(/\d{4}年\d{1,2}月\d{1,2}日\([日月火水木金土]\)/);
    await expect
      .poll(async () =>
        (await page.locator(".event-card h3").allTextContents()).sort(),
      )
      .toEqual(titles);
    await page.getByRole("button", { name: "一覧表示", exact: true }).click();
    await expect(page.locator(".calendar-event-groups")).toHaveCount(0);
    await expect
      .poll(async () =>
        (await page.locator(".event-card h3").allTextContents()).sort(),
      )
      .toEqual(titles);
    await expectNoHorizontalOverflow(page);
  });

  test("search automatically includes events beyond the first page", async ({
    page,
  }, testInfo) => {
    await login(page, studentEmail(testInfo.project.name));
    await openSearch(page);

    const laterEvent = page.getByRole("button", {
      name: "E2E ページングイベント 30の詳細を見る",
    });
    await expect(laterEvent).toHaveCount(0);
    await page
      .getByRole("textbox", { name: "イベントを検索" })
      .fill("E2E ページングイベント 30");
    await expect(laterEvent).toBeVisible();
    await expect(
      page.locator(".event-pagination"),
    ).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test("student can submit a new application through functions", async ({
    page,
  }, testInfo) => {
    const eventTitle = `E2E 追加募集イベント ${projectVariant(testInfo.project.name)}`;
    await login(page, studentEmail(testInfo.project.name));

    await openSearch(page);
    await page
      .getByRole("textbox", { name: "イベントを検索" })
      .fill("追加募集");
    await page
      .getByRole("button", { name: `${eventTitle}の詳細を見る` })
      .click();
    await expect(page.getByRole("dialog", { name: eventTitle })).toBeVisible();

    await page.getByRole("button", { name: "このイベントに参加する" }).click();
    await expect(page.locator('[aria-modal="true"]')).toHaveCount(1);
    await expect(page.getByRole("dialog", { name: eventTitle })).toBeHidden();
    await confirmApplication(page, {
      message: `${projectVariant(testInfo.project.name)}から参加します。`,
    });

    await expect(
      page.getByText("参加申請を送信しました。全体チャットを確認できます。"),
    ).toBeVisible();
    await expect(
      page.locator(".chat-panel"),
    ).toBeVisible();
    await expect(
      page.locator(".chat-panel-title strong").filter({ hasText: eventTitle }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "メッセージ履歴" }),
    ).toBeVisible();
  });

  test("student can check application status after a lost response", async ({ page }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `event-e2e-recovery-${suffix}`;
    const applicationId = `${eventId}_student-e2e-${suffix}`;
    const title = `E2E 通信確認イベント ${projectVariant(testInfo.project.name)}`;
    await deleteFirestoreDocument(`eventApplications/${applicationId}`);
    await deleteFirestoreDocument(`thirdPartyProvisionLogs/${applicationId}`);
    await writeFirestoreDocument(`events/${eventId}`, { applicantCount: { integerValue: "0" } }, ["applicantCount"]);
    await login(page, studentEmail(testInfo.project.name));
    await openSearch(page);
    await page.getByRole("textbox", { name: "イベントを検索" }).fill(title);
    await page.getByRole("button", { name: `${title}の詳細を見る` }).click();
    await page.getByRole("button", { name: "このイベントに参加する" }).click();
    // #336 Keep the submitted values fixed until receipt recovery completes.
    const releaseSubmit = Promise.withResolvers<void>();
    await page.route("**/submitApplication", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await releaseSubmit.promise;
      await route.abort("failed");
    });
    await confirmApplication(page);
    try {
      await expect(page.getByLabel("主催者へのメッセージ（任意）")).toBeDisabled();
    } finally {
      releaseSubmit.resolve();
    }
    await expect(page.getByText(/受付記録を確認できません|通信エラーのため/)).toBeVisible();
    await expect(page.getByLabel("主催者へのメッセージ（任意）")).toHaveValue("E2Eから参加を希望します。");
    const projectId = process.env.VITE_FIREBASE_PROJECT_ID ?? "demo-aizu-connect-e2e";
    const port = process.env.VITE_FIREBASE_FIRESTORE_EMULATOR_PORT ?? "8080";
    const missingApplication = await fetch(
      `http://127.0.0.1:${port}/v1/projects/${projectId}/databases/(default)/documents/eventApplications/${applicationId}`,
      { headers: { Authorization: "Bearer owner" } },
    );
    expect(missingApplication.status).toBe(404);
    expect((await readFirestoreDocument(`events/${eventId}`)).fields?.applicantCount?.integerValue).toBe("0");
    await page.unroute("**/submitApplication");
    // Forward the retry, then lose its response after the server has committed.
    await page.route("**/submitApplication", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort("failed");
    });
    if (testInfo.project.name === "chromium") {
      await page.route("**/getApplicationReceipt", route => route.abort("failed"));
      await confirmApplication(page);
      await expect(page.getByText(/再試行時に受付状況を確認/)).toBeVisible();
      await page.unroute("**/getApplicationReceipt");
      await page.unroute("**/submitApplication");
      const message = "受付確認後の訂正";
      await confirmApplication(page, {message});
      await expect(page.getByText(/現在の入力は未送信/)).toBeVisible();
      await confirmApplication(page, {message});
      await expect(page.getByText(/申込の受付記録を確認しました/)).toBeVisible();
      expect((await readFirestoreDocument(`eventApplications/${applicationId}`)).fields?.participantMessage?.stringValue).toBe(message);
    } else {
      await confirmApplication(page);
      await expect(page.getByText(/申込の受付記録を確認しました/)).toBeVisible();
    }
    await expect(page.getByRole("heading", { name: "参加履歴" })).toBeVisible();
    const application = page.locator(".application-item").filter({ hasText: title });
    await expect(application.getByText("主催者確認中", { exact: true })).toBeVisible();
    expect((await readFirestoreDocument(`eventApplications/${applicationId}`)).fields?.status?.stringValue).toBe("pending");
    expect((await readFirestoreDocument(`events/${eventId}`)).fields?.applicantCount?.integerValue).toBe("1");
    await page.unroute("**/submitApplication");
  });

  test("#93 participant sees a revised date while the original listing is still loaded", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = "student-e2e-" + suffix;
    const eventId = "date-review-" + suffix;
    const { fields } = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    const oldDate = new Date(Date.now() + 86400_000);
    const newDate = new Date(Date.now() + 2 * 86400_000);
    const oldStamp = { timestampValue: oldDate.toISOString() };
    const newStamp = { timestampValue: newDate.toISOString() };
    const title = "E2E 開催日変更 " + suffix;
    await writeFirestoreDocument(`events/${eventId}`, {
      ...fields,
      title: { stringValue: title },
      startAt: oldStamp,
      endAt: oldStamp,
    });
    const applicationPath = `eventApplications/${eventId}_${studentId}`;
    await writeFirestoreDocument(applicationPath, {
      eventId: { stringValue: eventId },
      studentId: { stringValue: studentId },
      eventTitle: { stringValue: title },
      organizationId: { stringValue: "org-e2e-" + suffix },
      organizationName: { stringValue: "E2E主催団体" },
      status: { stringValue: "confirmed" },
      createdAt: { timestampValue: new Date().toISOString() },
      eventStartAt: oldStamp,
      eventEndAt: oldStamp,
    });
    await login(page, studentEmail(testInfo.project.name), password, `/?join=${eventId}`);
    const row = page.locator(".application-item").filter({ hasText: title });
    await row.getByRole("button", { name: "詳細を見る" }).click();
    await page.getByRole("dialog", { name: title }).getByRole("button", { name: "閉じる" }).click();
    await page.getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: "活動" }).click();
    await expect(row.locator(".date-block strong")).toHaveText(String(oldDate.getDate()));
    await writeFirestoreDocument(`events/${eventId}`, {
      revision: { integerValue: "1" },
      startAt: newStamp,
      endAt: newStamp,
      startAtLabel: { stringValue: "変更後の開催日時" },
    }, ["revision", "startAt", "endAt", "startAtLabel"]);
    await writeFirestoreDocument(applicationPath, {
      eventRevision: { integerValue: "1" },
      eventStartAt: newStamp,
      eventEndAt: newStamp,
    }, ["eventRevision", "eventStartAt", "eventEndAt"]);
    await expect(row.locator(".date-block strong")).toHaveText(String(newDate.getDate()));
    await row.getByRole("button", { name: "詳細を見る" }).click();
    await expect(page.getByRole("dialog", { name: title })).toContainText("変更後の開催日時");
  });

  test("#95 updated inquiry is sent after the first response is lost", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    // An application from another flow sends join links to the activity list.
    const id = `event-inquiry-${suffix}-${testInfo.retry}`;
    const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    await writeFirestoreDocument(`events/${id}`, {
      ...fields,
      title: {stringValue: `E2E 問い合わせ ${suffix}`},
      applicantCount: {integerValue: "0"},
    } as Parameters<typeof writeFirestoreDocument>[1]);
    try {
      await page.route("**/eventContact", async (route) => {
        if (route.request().postDataJSON()?.data?.action === "inquirySend") {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          await route.fulfill({
            response, status: 503,
            json: {error:{status:"UNAVAILABLE",message:"Response lost"}},
          });
        } else {
          await route.continue();
        }
      });
      await login(page, studentEmail(testInfo.project.name), password, `/?join=${id}`);
      await page.getByRole("button", { name: "主催者だけに問い合わせる" }).click();
      const dialog = page.getByRole("dialog", { name: "イベントの連絡" });
      const input = dialog.getByRole("textbox", { name: "問い合わせ内容" });
      const send = dialog.getByRole("button", { name: "送信", exact: true });
      await expect(send).toBeEnabled();
      await input.fill("元の問い合わせ");
      await expect(input).toHaveValue("元の問い合わせ");
      await send.click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await expect(input).toHaveValue("元の問い合わせ");
      await page.unroute("**/eventContact");
      await input.fill("訂正後の問い合わせ");
      await send.click();
      await expect(dialog.getByText("送信しました。", { exact: true })).toBeVisible();
      await expect(dialog.getByText("元の問い合わせ", { exact: true })).toBeVisible();
      await expect(dialog.getByText("訂正後の問い合わせ", { exact: true })).toBeVisible();
    } finally {
      await deleteFirestoreDocument(`events/${id}`);
    }
  });

  test("#234 retries an older inquiry page without removing the current messages or reply draft", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `inquiry-history-${suffix}-${testInfo.retry}`;
    const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    await writeFirestoreDocument(`events/${eventId}`, {
      ...fields,
      title: {stringValue: "問い合わせ履歴の再試行"},
      applicantCount: {integerValue: "0"},
    });
    const waiting = Promise.withResolvers<void>();
    let first = true;
    await page.route("**/eventContact", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      if (data.eventId !== eventId || data.action !== "inquiryPage") return route.continue();
      if (!data.before) await waiting.promise;
      if (data.before && first) {
        first = false;
        return route.fulfill({status: 503, json: {error: {status: "UNAVAILABLE", message: "test"}}});
      }
      const item = {id: data.before ? "older" : "latest",
        text: data.before ? "前の問い合わせ" : "直近の問い合わせ", fromOrganizer: true,
        createdAt: Date.now()};
      return route.fulfill({json: {result: {
        title: "問い合わせの確認", replies: [item], next: data.before ? null : "older",
        nextNewer: null, focus: null, thread: null, startAt: null,
      }}});
    });
    try {
      await login(page, studentEmail(testInfo.project.name), password, `/?join=${eventId}`);
      await page.getByRole("button", {name: "主催者だけに問い合わせる"}).click();
      const dialog = page.getByRole("dialog", {name: "イベントの連絡"});
      await expect(dialog.getByRole("status").filter({hasText: "メッセージを読み込み中です"})).toBeVisible();
      await expect(dialog.getByText("まだメッセージはありません。")).toHaveCount(0);
      waiting.resolve();
      await expect(dialog.getByText("直近の問い合わせ", {exact: true})).toBeVisible();
      const draft = dialog.getByRole("textbox", {name: "問い合わせ内容"});
      await draft.fill("返信の下書き");
      await dialog.getByRole("button", {name: "古いメッセージを読み込む"}).click();
      await expect(dialog.getByRole("alert")).toContainText("追加のメッセージを取得できませんでした");
      await expect(draft).toHaveValue("返信の下書き");
      await expect(dialog.getByText("直近の問い合わせ", {exact: true})).toBeVisible();
      await dialog.getByRole("button", {name: /追加のメッセージ.*再試行/}).click();
      await expect(dialog.getByText("前の問い合わせ", {exact: true})).toBeVisible();
      await expect(draft).toHaveValue("返信の下書き");
    } finally {
      waiting.resolve();
      await deleteFirestoreDocument(`events/${eventId}`);
    }
  });

  test("#103 organization opens a specific unread inquiry and preserves other notifications", async ({
    page, browser,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    testInfo.setTimeout(90_000);
    const eventId = `inquiry-notify-${suffix}-${Date.now()}`;
    const otherEvent = eventId + "-other";
    const studentId = "student-e2e-" + suffix;
    const inquiryMessageId = (id: string) => createHash("sha256")
      .update(JSON.stringify([studentId, id + "-inquiry"]))
      .digest("hex").slice(0, 48);
    const notificationPath = (id: string) => `notifications/inquiry_${inquiryMessageId(id)}`;
    const title = "問い合わせ通知の確認企画";
    const otherTitle = title + "（別企画）";
    const {fields: base} = await readFirestoreDocument("events/event-e2e-open-" + suffix);
    const eventFields = (id: string, name: string) => ({
      ...base,
      id: {stringValue: id},
      title: {stringValue: name},
      status: {stringValue: "published"},
      createdBy: {stringValue: "org-e2e-" + suffix},
    });
    try {
      await writeFirestoreDocument("events/" + eventId, eventFields(eventId, title));
      await writeFirestoreDocument("events/" + otherEvent, eventFields(otherEvent, otherTitle));
      const senderContext = await browser.newContext();
      const sender = await senderContext.newPage();
      await login(sender, studentEmail(testInfo.project.name));
      for (const id of [eventId, otherEvent]) {
        const sent = await callEmulatedFunction(sender, "eventContact", {
          eventId: id,
          action: "inquirySend",
          requestId: id + "-inquiry",
          text: id === eventId ? "最初の企画への問い合わせ" : "別の企画への問い合わせ",
        });
        expect(sent.ok, JSON.stringify(sent.body)).toBe(true);
      }
      await senderContext.close();
      await login(page, organizationEmail(testInfo.project.name));
      const panel = page.locator("details").filter({
        has: page.locator("summary").filter({hasText: "個別問い合わせ（未読"}),
      });
      await panel.locator("summary").click();
      const first = panel.getByRole("button", {name: new RegExp(title + " ·")});
      const second = panel.getByRole("button", {name: new RegExp(otherTitle.replace(/[（）]/g, "."))});
      await first.click();
      const contact = page.getByRole("dialog", {name: "イベントの連絡"});
      await expect(contact.getByText("最初の企画への問い合わせ", {exact: true})).toBeVisible();
      await expect(contact.getByRole("button", {name: "対応済みにする"})).toBeVisible();
      await expect(contact.getByRole("heading", {name:title})).toBeVisible();
      if (testInfo.project.name === "chromium") {
        // #115: intercept publication so this test never sends a real notice.
        const releaseNotice = Promise.withResolvers<void>();
        let payload: {file?: unknown} | undefined;
        await page.route("**/eventContact", async route => {
          if (route.request().method() !== "POST") return route.continue();
          const data = route.request().postDataJSON()?.data;
          if (data.action === "list") {
            return route.fulfill({json:{result:{title,manager:true,history:[],
              audiences:{confirmed:{count:1, token:"fixture"}}}}});
          }
          if (data.action === "publish") {
            payload = data;
            await releaseNotice.promise;
            return route.abort("failed");
          }
          if (data.action === "publishStatus") {
            return route.fulfill({json:{result:{text:"添付なし", audience:"confirmed", count:1}}});
          }
          return route.continue();
        });
        const notices = contact.getByRole("button", {name:"対象別のお知らせ"});
        await notices.click();
        await contact.locator('input[type=file]').setInputFiles({
          name:"fixture.txt", mimeType:"text/plain", buffer:Buffer.from("dummy"),
        });
        page.once("dialog", dialog => dialog.dismiss());
        await contact.getByRole("button", {name:"個別の問い合わせ"}).click();
        await expect(contact.locator('input[type=file]')).toBeVisible();
        page.once("dialog", dialog => dialog.accept());
        await contact.getByRole("button", {name:"個別の問い合わせ"}).click();
        await notices.click();
        await contact.getByRole("textbox", {name:"案内",exact:true}).fill("添付なし");
        await contact.getByRole("button", {name:"この対象に送信"}).click();
        await expect.poll(() => payload?.file).toBeNull();
        const text = contact.getByRole("textbox", {name:"案内",exact:true});
        await expect(text).toBeDisabled();
        await expect(contact.locator("input[type=file]")).toBeDisabled();
        await expect(contact.getByRole("button",{name:"再読み込み"})).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(contact).toBeVisible();
        releaseNotice.resolve();
        await contact.getByRole("button",{name:/送信済みの内容を確認/}).click();
        await expect(text).toHaveValue("添付なし");
        await text.fill("");
        await page.unroute("**/eventContact");
      }
      await contact.getByRole("button", {name: "閉じる", exact: true}).click();
      await expect(first).toHaveCount(0);
      await expect(second).toBeVisible();
      // The list can hide a notification optimistically while the write is pending.
      await expect.poll(async () =>
        (await readFirestoreDocument(notificationPath(eventId))).fields?.isRead?.booleanValue,
      ).toBe(true);
      expect(
        (await readFirestoreDocument(notificationPath(otherEvent))).fields?.isRead?.booleanValue,
      ).toBe(false);
      await page.reload();
      await expect(panel.locator("summary")).toBeVisible();
      await panel.locator("summary").click();
      await expect(first).toHaveCount(0);
      await expect(second).toBeVisible();
    } finally {
      for (const id of [eventId, otherEvent]) {
        const messageId = inquiryMessageId(id);
        const inquiry = `events/${id}/contactInquiries/${studentId}`;
        await deleteFirestoreDocument(notificationPath(id));
        await deleteFirestoreDocument(`${inquiry}/messages/${messageId}`);
        await deleteFirestoreDocument(inquiry);
        await deleteFirestoreDocument("events/" + id);
        await deleteFirestoreDocument(`eventCheckIns/${id}`);
        await deleteFirestoreDocument(`chatRooms/event_${id}/members/org-e2e-${suffix}`);
        await deleteFirestoreDocument(`chatRooms/event_${id}/messages/welcome`);
        await deleteFirestoreDocument(`chatRooms/event_${id}`);
      }
    }
  });

  test("#96 deputy keeps a custom cover when editing the description", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = "student-e2e-" + suffix;
    const eventId = "deputy-cover-" + suffix;
    const title = "E2E 副代表の画像保持 " + suffix;
    const cover = "https://example.com/custom-event-cover.png";
    const { fields } = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    await writeFirestoreDocument(`events/${eventId}`, {
      ...fields,
      title: { stringValue: title },
      imageUrl: { stringValue: cover },
    });
    await writeFirestoreDocument(`eventStaff/${eventId}/operators/${studentId}`, {
      uid: { stringValue: studentId },
      eventId: { stringValue: eventId },
      ownerId: { stringValue: "org-e2e-" + suffix },
      eventTitle: { stringValue: title },
      status: { stringValue: "active" },
      role: { stringValue: "deputy" },
    });
    await login(page, studentEmail(testInfo.project.name));
    await page.getByRole("button", { name: "企画" }).click();
    const assignments = page.locator("details").filter({ has: page.getByText("共同運営の招待と担当イベント", {exact:true}) });
    await assignments.locator("summary").click();
    await assignments.getByRole("button", { name: "企画を編集" }).click();
    await page.getByLabel("活動の概要").fill("副代表が概要だけを更新する回帰テストです。");
    await page.getByRole("button", { name: "イベント写真", exact: true })
      .setInputFiles(fixtureImage);
    await page.getByRole("dialog", { name: "イベント写真の範囲を調整" })
      .getByRole("button", { name: "選び直す" }).click();
    const progress = page.getByRole("navigation", { name: "企画作成の手順" });
    await progress.getByRole("button", { name: /開催情報/ }).click();
    await progress.getByRole("button", { name: /詳細・確認/ }).click();
    await page.getByRole("button", { name: "公開前プレビュー" }).click();
    const preview = page.getByRole("dialog", { name: title });
    await expect(preview.locator(".detail-visual img")).toHaveAttribute("src", cover);
    await preview.getByRole("button", { name: "プレビューを閉じる" }).click();
    await page.getByRole("button", { name: "変更を審査へ送る" }).click();
    await expect(page.getByText("活動を修正して再申請しました。")).toBeVisible();
    expect((await readFirestoreDocument(`eventRevisions/${eventId}`)).fields?.imageUrl?.stringValue)
      .toBe(cover);
  });

  test("#164 preserves separate activity report drafts and consent", async ({page}, testInfo) => {
  const title = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
  await login(page, organizationEmail(testInfo.project.name));
  await page.getByRole("button", {name: /^イベント/}).click();
  await page.getByRole("textbox", {name: "企画したイベントを検索"}).fill(title);
  await page.getByRole("button", {name: new RegExp(escapeRegExp(title) + " .* 公開中")}).click();
  const reportTab = page.getByRole("navigation", {name: "イベント管理"})
    .getByRole("button", {name: "活動報告", exact: true});
  await reportTab.click();
  const body = page.getByLabel("活動報告本文");
  const consent = page.getByRole("checkbox", {name: /本文・写真の権利/});
  await body.fill("イベントAの下書き");
  await consent.check();
  await page.getByRole("button", {name: "イベントを変更"}).click();
  await page.locator(".organization-event-picker-list button")
    .filter({hasNotText: title}).first().click();
  await reportTab.click();
  await expect(body).toHaveValue("");
  await expect(consent).not.toBeChecked();
  await expect(page.getByRole("button", {name: "活動報告を公開"})).toBeDisabled();
  await page.getByRole("button", {name: "イベントを変更"}).click();
  await page.locator(".organization-event-picker-list button").filter({hasText: title}).first().click();
  await reportTab.click();
  await expect(body).toHaveValue("イベントAの下書き");
  await expect(consent).toBeChecked();
  await body.fill("公開内容を変更");
  await expect(consent).not.toBeChecked();
});

test("#237 publishes the originating event report after switching events", async ({ page }, testInfo) => {
  testInfo.setTimeout(60_000);
  const suffix = projectSuffix(testInfo.project.name);
  const uid = `org-report-e2e-${suffix}`;
  const role = (value: "student" | "organization") =>
    expect(async () => {
      await writeFirestoreDocument(`users/${uid}`, { role: { stringValue: value } }, ["role"]);
    }).toPass({ timeout: 12_000 });
  await role("organization");
  const { fields } = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
  const events = [
    { id: `report-origin-${suffix}-${testInfo.retry}`, title: "活動報告 元の企画" },
    { id: `report-other-${suffix}-${testInfo.retry}`, title: "活動報告 別の企画" },
  ];
  for (const event of events) {
    await writeFirestoreDocument(`events/${event.id}`, {
      ...fields,
      title: { stringValue: event.title },
      createdBy: { stringValue: uid },
      organizationId: { stringValue: uid },
      startAt: { timestampValue: new Date(Date.now() + 91 * 86_400_000).toISOString() },
    });
  }
  let beginUpload!: () => void;
  let releaseUpload!: () => void;
  const started = new Promise<void>(resolve => { beginUpload = resolve; });
  const gate = new Promise<void>(resolve => { releaseUpload = resolve; });
  await page.route(url => url.searchParams.get("name")?.includes(`/${events[0].id}/`) ?? false, async route => {
    if (route.request().method() === "POST") {
      beginUpload();
      await gate;
    }
    await route.continue();
  });

  await login(page, `${uid}@example.com`);
  await page.getByRole("navigation", { name: "企画管理メニュー" })
    .getByRole("button", { name: /^イベント/ }).click();
  await page.getByRole("textbox", { name: "企画したイベントを検索" }).fill(events[0].title);
  await page.locator(".managed-event-row").filter({ hasText: events[0].title })
    .getByRole("button", { name: new RegExp("^" + events[0].title) }).click();
  const management = page.getByRole("navigation", { name: "イベント管理" });
  const openReport = () => management.getByRole("button", { name: "活動報告", exact: true }).click();
  const body = page.getByLabel("活動報告本文");
  const consent = page.getByRole("checkbox", { name: /本文・写真の権利/ });
  await openReport();
  await body.fill("送信を開始した企画Aの報告");
  await page.getByLabel("活動報告の写真").setInputFiles(fixtureImage);
  await consent.check();
  await page.getByRole("button", { name: "活動報告を公開" }).click();
  try {
    await started;
    await page.getByRole("button", { name: "イベントを変更" }).click();
    await page.locator(".organization-event-picker-list button").filter({ hasText: events[1].title }).click();
    await openReport();
    await expect(body).toHaveValue("");
    await body.fill("企画Bの下書き");
  } finally {
    releaseUpload();
  }
  await expect(page.getByText("活動報告を公開しました。")).toBeVisible();
  await expect(body).toHaveValue("企画Bの下書き");
  const saved = await readFirestoreDocument(`eventReports/${events[0].id}`);
  expect(saved.fields?.summary?.stringValue).toBe("送信を開始した企画Aの報告");
  await page.getByRole("button", { name: "イベントを変更" }).click();
  await page.locator(".organization-event-picker-list button").filter({ hasText: events[0].title }).click();
  await openReport();
  await expect(body).toHaveValue("");

  const pick = async (title: string) => {
    await page.getByRole("button", { name: "イベントを変更" }).click();
    await page.locator(".organization-event-picker-list button").filter({ hasText: title }).click();
  };
  await pick(events[1].title);
  await openReport();
  await expect(body).toHaveValue("企画Bの下書き");
  try {
    await role("student");
    await expect(page.getByRole("navigation", { name: "メインナビゲーション" })).toBeVisible();
    await page.getByRole("button", { name: "企画", exact: true }).click();
    await page.locator(".organization-event-picker-list button")
      .filter({ hasText: events[1].title }).click();
    await openReport();
    await expect(body).toHaveValue("");
  } finally {
    await role("organization");
  }
});

test("#237 keeps the current event counts when an earlier request finishes last", async ({page}, testInfo) => {
  const suffix = projectSuffix(testInfo.project.name);
  const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
  const earlier = {id: `count-earlier-${suffix}`, title: "集計の検証 先の企画"};
  const later = {id: `count-later-${suffix}`, title: "集計の検証 次の企画"};
  for (const event of [earlier, later]) {
    await writeFirestoreDocument(`events/${event.id}`, {
      ...fields, title: {stringValue: event.title}, startAt: {timestampValue: new Date(Date.now() + 91 * 86_400_000).toISOString()}, createdAt: {timestampValue: new Date().toISOString()},
    });
  }
  let release!: () => void;
  let started!: () => void;
  let sent!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const earlierStarted = new Promise<void>(resolve => { started = resolve; });
  const earlierSent = new Promise<void>(resolve => { sent = resolve; });
  await page.route("**/getOrganizerEventCounts", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const ids: string[] = route.request().postDataJSON().data.eventIds;
    const earlierOnly = ids.length === 1 && ids[0] === earlier.id;
    if (earlierOnly) {
      started();
      await gate;
    }
    await route.fulfill({json: {result: ids.map(id => ({
      id, confirmed: id === later.id ? 7 : 3, pending: 0,
    }))}});
    if (earlierOnly) sent();
  });
  await login(page, organizationEmail(testInfo.project.name));
  await page.getByRole("button", { name: /^イベント/ }).click();
  const search = page.getByRole("textbox", { name: "企画したイベントを検索" });
  const row = page.locator(".managed-event-row").filter({hasText: later.title});
  try {
    await search.fill(earlier.title);
    await earlierStarted;
    await search.fill(later.title);
    await expect(row).toContainText("参加確定・出欠 7人");
  } finally {
    release();
  }
  await earlierSent;
  await expect(row).toContainText("参加確定・出欠 7人");
});

test("#194 #195 opens quick creation details without a sticky footer", async ({page}, testInfo) => {
  await login(page, studentEmail(testInfo.project.name));
  await page.getByRole("button", {name: "企画"}).click();
  await page.getByRole("navigation", {name: "企画管理メニュー"})
    .getByRole("button", {name: /^企画作成/}).click();
  await page.getByRole("button", {name: "かんたん作成"}).click();
  await page.locator("summary").filter({hasText: "詳細設定"}).click();
  await expect(page.getByLabel("アクセス方法")).toBeVisible();
  await expect(page.locator(".event-form-foot")).not.toHaveCSS("position", "sticky");
});

test("student can open the planning dashboard and submit an event plan", async ({
    page,
  }, testInfo) => {
    const eventTitle = `E2E 学生企画 ${testInfo.project.name}-${testInfo.retry}`;
    await login(page, studentEmail(testInfo.project.name));

    await page.getByRole("button", { name: "企画" }).click();
    await expect(
      page.getByRole("heading", { name: "イベント運営" }),
    ).toBeVisible();
    const managementNav = page.getByRole("navigation", {
      name: "企画管理メニュー",
    });
    await expect(
      managementNav.getByRole("button", { name: /^企画作成/ }),
    ).toBeVisible();
    await expect(
      managementNav.getByRole("button", { name: /^イベント/ }),
    ).toBeVisible();
    await expect(
      managementNav.getByRole("button", { name: /^参加者/ }),
    ).toBeVisible();
    await expect(
      managementNav.getByRole("button", { name: /^全体チャット/ }),
    ).toBeVisible();
    await managementNav.getByRole("button", { name: /^企画作成/ }).click();
    await expect(
      page.getByRole("heading", { name: "新しいイベント" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "かんたん作成" }).click();
    await expect(page.getByLabel("開始日時")).toBeVisible();
    await expect(page.getByRole("button", { name: "企画を申請する" })).toBeVisible();
    await page.getByLabel("活動名").fill("切替の確認");
    await page.getByRole("button", { name: "手順を分けて入力" }).click();
    await expect(page.getByLabel("活動名")).toHaveValue("切替の確認");
    await page.getByLabel("活動名").clear();
    await page.getByRole("button", { name: "勉強会" }).click();

    const titleField = page.getByLabel("活動名");
    const summaryField = page.getByLabel("活動の概要");
    const takeawaysField =
      page.getByLabel("イベントで体験できること（1行ずつ）");
    const eventFormProgress = page.getByRole("navigation", {
      name: "企画作成の手順",
    });
    await expect(
      eventFormProgress.getByRole("button", { name: /基本情報/ }),
    ).toBeVisible();
    await expect(
      eventFormProgress.getByRole("button", { name: /開催情報/ }),
    ).toBeVisible();
    await expect(
      eventFormProgress.getByRole("button", { name: /詳細・確認/ }),
    ).toBeVisible();
    await expect(page.getByLabel("過去の雰囲気・当日の空気感")).toHaveCount(0);
    await expect(titleField).toHaveValue("");
    await expect(titleField).toHaveAttribute(
      "placeholder",
      "はじめての学び合い会",
    );
    await expect(summaryField).toHaveValue("");
    await expect(summaryField).toHaveAttribute(
      "placeholder",
      /テーマに興味がある人が集まり/,
    );
    await expect(takeawaysField).toHaveValue("");
    await expect(takeawaysField).toHaveAttribute(
      "placeholder",
      /新しいテーマを学ぶ/,
    );
    await expect
      .poll(() =>
        titleField.evaluate((element) => element.matches(":placeholder-shown")),
      )
      .toBe(true);

    await titleField.fill(eventTitle);
    await summaryField.fill("学生が気軽に立ち上げる企画のE2E確認です。");
    await takeawaysField.fill(
      "新しいテーマを学ぶ\n小さな成果物を作る\n一緒に学ぶ仲間を見つける",
    );
    await expect
      .poll(() =>
        titleField.evaluate((element) => element.matches(":placeholder-shown")),
      )
      .toBe(false);
    await expect(page.getByLabel("初心者歓迎度")).toHaveValue("誰でも歓迎");
    await expect(
      page.getByText("JPEG・PNG・WebP / 20MB未満（保存時に自動圧縮）"),
    ).toBeVisible();
    const eventImageInput = page.getByRole("button", {
      name: "イベント写真",
      exact: true,
    });
    await eventImageInput.setInputFiles(fixtureImage);
    const cropDialog = page.getByRole("dialog", {
      name: "イベント写真の範囲を調整",
    });
    await expect(cropDialog).toBeVisible();
    await cropDialog.getByRole("button", { name: "選び直す" }).click();
    await expect(cropDialog).toBeHidden();
    const eventImagePreview = page.locator(
      ".event-form-card .event-image-preview img",
    );
    await expect(eventImagePreview).toHaveAttribute(
      "src",
      /event-learning\.svg(?:\?no-inline)?$/,
    );

    await eventImageInput.setInputFiles(fixtureImage);
    await expect(cropDialog).toBeVisible();
    await cropDialog.getByRole("button", { name: "画像を拡大" }).click();
    await expect(cropDialog.getByLabel("画像の拡大率")).toHaveValue("1.1");
    await cropDialog.getByRole("button", { name: "中央に戻す" }).click();
    await expect(cropDialog.getByLabel("画像の拡大率")).toHaveValue("1");
    await cropDialog.getByLabel("画像の拡大率").fill("1.2");
    await cropDialog.getByRole("button", { name: "この範囲を使う" }).click();
    await expect(cropDialog).toBeHidden();
    await page.getByRole("button", { name: "元の写真から再調整" }).click();
    await expect(cropDialog).toBeVisible();
    await cropDialog.getByLabel("画像の拡大率").fill("1.1");
    await cropDialog.getByRole("button", { name: "この範囲を使う" }).click();
    await expect(cropDialog).toBeHidden();
    await eventFormProgress
      .getByRole("button", { name: /開催情報/ })
      .click();
    await expect(page.getByLabel("開始日時")).toBeVisible();
    await expect(page.getByLabel("アクセス方法")).toBeHidden();
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    nextWeek.setHours(18, 0, 0, 0);
    await page.getByLabel("開始日時").fill(nextWeek.toISOString().slice(0, 16));
    await eventFormProgress
      .getByRole("button", { name: /詳細・確認/ })
      .click();
    await expect(page.getByLabel("アクセス方法")).toBeVisible();
    const preview = page.getByRole("dialog", { name: eventTitle });
    await page
      .getByRole("button", { name: "公開前プレビュー", exact: true })
      .click();
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(
      "学生が気軽に立ち上げる企画のE2E確認です。",
    );
    await expect(preview).toContainText("一緒に学ぶ仲間を見つける");
    await preview.getByRole("button", { name: "プレビューを閉じる" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByLabel("開始日時")).toHaveValue(
      nextWeek.toISOString().slice(0, 16),
    );
    await eventFormProgress.getByRole("button", { name: /基本情報/ }).click();
    const updatedSummary = "プレビューを閉じて更新した企画の概要です。";
    await summaryField.fill(updatedSummary);
    await page.getByRole("button",{name:"質問を追加"}).click();
    await page.getByRole("textbox",{name:"申込質問1",exact:true}).fill("集合場所");
    await page.getByLabel("申込質問1の形式").selectOption("select");
    const choices=page.getByLabel("申込質問1の選択肢");
    await choices.pressSequentially("A,B");
    await expect(choices).toHaveValue("A,B");
    await eventFormProgress.getByRole("button",{name:/開催情報/}).click();
    const cancelDeadline = new Date(nextWeek.getTime()-24*3600_000).toISOString().slice(0,16);
    await page.getByLabel("キャンセル期限",{exact:true}).fill(cancelDeadline);
    await eventFormProgress.getByRole("button", { name: /詳細・確認/ }).click();
    await page
      .getByRole("button", { name: "公開前プレビュー", exact: true })
      .click();
    await expect(preview).toContainText(updatedSummary);
    await preview.getByRole("button", { name: "プレビューを閉じる" }).click();
    await expect(summaryField).toHaveValue(updatedSummary);
    await page.getByRole("button", { name: "企画を申請する" }).click();

    await expect(page.getByText("活動を審査へ申請しました。")).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: new RegExp(`^${escapeRegExp(eventTitle)}\\s`),
      }),
    ).toBeVisible();

    const submittedEvent = page
      .locator(".managed-event-row")
      .filter({ hasText: eventTitle });
    await expect(submittedEvent.getByText("審査中")).toBeVisible();
    await submittedEvent.getByRole("button", { name: new RegExp(`^${escapeRegExp(eventTitle)}\\s`) }).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"回答",exact:true}).click();
    await page.locator(".event-survey-results > summary").click();
    await expect(page.getByRole("region", { name: "開催後アンケートの回答" }).getByText("まだ回答はありません。")).toBeVisible();
    await page.getByRole("button", { name: /団体ホーム/ }).click();
    await page.getByRole("button", { name: /^イベント/ }).click();
    await submittedEvent.getByRole("button", { name: "複製" }).click();
    await expect(page.getByLabel("活動名")).toHaveValue(
      `${eventTitle}（複製）`,
    );
    await expect(page.getByLabel("開始日時")).toHaveValue("");
    await expect(choices).toHaveValue("A,B");
    await eventFormProgress.getByRole("button",{name:/開催情報/}).click();
    await expect(page.getByLabel("キャンセル期限",{exact:true})).toHaveValue("");
    await eventFormProgress.getByRole("button",{name:/基本情報/}).click();
    await expect(eventImagePreview).toHaveAttribute(
      "src",
      /event-learning\.svg(?:\?no-inline)?$/,
    );
    await page.getByRole("button", { name: /団体ホーム/ }).click();
    await page.getByRole("button", { name: /^イベント/ }).click();
    await submittedEvent.getByRole("button", { name: "編集" }).click();
    await expect(
      page.getByRole("heading", { name: "イベントを編集", level: 1 }),
    ).toBeVisible();
    const updatedTitle = `${eventTitle} 修正版`;
    await page.getByLabel("活動名").fill(updatedTitle);
    await eventFormProgress
      .getByRole("button", { name: /開催情報/ })
      .click();
    await eventFormProgress
      .getByRole("button", { name: /詳細・確認/ })
      .click();
    await page.getByRole("button", { name: "変更を審査へ送る" }).click();
    await expect(
      page.getByText("活動を修正して再申請しました。"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: new RegExp(`^${escapeRegExp(updatedTitle)}\\s`),
      }),
    ).toBeVisible();
  });

  test("student can crop and save a profile image", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    await login(page, `student-late-${suffix}@u-aizu.ac.jp`);

    await page
      .getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: "プロフィール" })
      .click();
    await page.locator(".profile-edit-button").click();
    await expect(
      page.getByText("JPEG・PNG・WebP / 20MB未満（保存時に自動圧縮）"),
    ).toBeVisible();
    const imageInput = page.getByRole("button", {
      name: "プロフィール画像",
      exact: true,
    });
    const cropDialog = page.getByRole("dialog", {
      name: "プロフィール画像の範囲を調整",
    });
    let releaseCropper: () => void = () => {};
    const cropperReady = new Promise<void>((resolve) => {
      releaseCropper = resolve;
    });
    await page.route(
      /\/src\/components\/ImageCropper\.tsx(?:\?.*)?$/,
      async (route) => {
        await cropperReady;
        await route.continue();
      },
    );
    try {
      await imageInput.setInputFiles(fixtureImage);
      await expect(
        cropDialog.getByText("画像編集を読み込んでいます。", { exact: true }),
      ).toBeVisible();
      await expect(
        cropDialog.getByRole("button", { name: "画像の切り抜きを閉じる" }),
      ).toBeFocused();
      await expect(
        cropDialog.getByRole("button", { name: "この範囲を使う" }),
      ).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(cropDialog).toBeHidden();
    } finally {
      releaseCropper();
      await page.unrouteAll({ behavior: "wait" });
    }
    await imageInput.setInputFiles(fixtureImage);
    await expect(cropDialog).toBeVisible();
    await expect(
      cropDialog.getByText("ドラッグで移動", { exact: true }),
    ).toBeVisible();
    await cropDialog.getByRole("button", { name: "画像を拡大" }).click();
    await cropDialog.getByRole("button", { name: "画像を縮小" }).click();
    await cropDialog.getByLabel("画像の拡大率").fill("1.3");
    await cropDialog.getByRole("button", { name: "この範囲を使う" }).click();
    await expect(cropDialog).toBeHidden();
    await page.getByRole("button", { name: "元の写真から再調整" }).click();
    await expect(cropDialog).toBeVisible();
    await cropDialog.getByRole("button", { name: "この範囲を使う" }).click();
    await expect(cropDialog).toBeHidden();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    await expect(page.getByText("プロフィールを更新しました。")).toBeVisible();
    await expect(page.locator(".profile-avatar img")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("application joins the event-wide chat with history", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(90_000);
    const variant = projectVariant(testInfo.project.name);
    const eventTitle = `E2E 全体チャットイベント ${variant}`;
    const email = `student-late-${projectSuffix(testInfo.project.name)}@u-aizu.ac.jp`;
    await login(page, email);

    await openSearch(page);
    await page
      .getByRole("textbox", { name: "イベントを検索" })
      .fill("全体チャットイベント");
    await page
      .getByRole("button", { name: `${eventTitle}の詳細を見る` })
      .click();
    await page.getByRole("button", { name: "このイベントに参加する" }).click();
    await confirmApplication(page);

    await expect(
      page.locator(".chat-panel"),
    ).toBeVisible({timeout: 25_000});
    const activeConversation = page.getByRole("button", {
      name: "チャット一覧へ戻る",
    });
    const eventRoom = page
      .locator(".conversation-item")
      .filter({ hasText: eventTitle });
    if (!(await activeConversation.isVisible())) {
      await expect(eventRoom).toBeVisible();
      await eventRoom.click();
    }
    await expect(
      page.locator("p", { hasText: "履歴メッセージ 120" }),
    ).toBeVisible();
    await expect(
      page.locator("p", { hasText: "履歴メッセージ 001" }),
    ).toBeHidden();
    await page
      .getByRole("button", { name: "過去のメッセージを読み込む" })
      .click();
    await expect(
      page.locator("p", { hasText: "履歴メッセージ 001" }),
    ).toBeVisible();
    if (await activeConversation.isVisible()) {
      await activeConversation.click();
    }
    await expect(eventRoom).toBeVisible();
    await expect(eventRoom).toContainText("E2E主催団体");
    await expect(page.getByText("個別チャット", { exact: true })).toHaveCount(
      0,
    );
  });

  test("full events use the waitlist instead of blocking applications", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(45_000);
    const eventTitle = `E2E 満員イベント ${projectVariant(testInfo.project.name)}`;
    await login(page, studentEmail(testInfo.project.name), password, "/", true);

    await openSearch(page);
    await page
      .getByRole("textbox", { name: "イベントを検索" })
      .fill(eventTitle);
    await page
      .getByRole("button", { name: `${eventTitle}の詳細を見る` })
      .click();
    await page
      .getByRole("button", { name: "キャンセル待ちに登録する" })
      .click();
    await confirmApplication(page, { waitlist: true });

    await expect(
      page.getByText("キャンセル待ちに登録しました。空きが出たら通知します。"),
    ).toBeVisible();
    const applicationItem = page
      .locator(".application-item")
      .filter({ hasText: eventTitle });
    await expect(
      applicationItem.getByText("キャンセル待ち", { exact: true }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("a cancellation promotes the next waitlisted participant", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(45_000);
    const suffix = projectSuffix(testInfo.project.name);
    const eventTitle = `E2E 満員イベント ${projectVariant(testInfo.project.name)}`;

    await login(page, `student-late-${suffix}@u-aizu.ac.jp`);
    const nav = page.getByRole("navigation", {
      name: "メインナビゲーション",
    });
    await nav.getByRole("button", { name: /^活動/ }).click();
    const occupiedApplication = page
      .locator(".application-item")
      .filter({ hasText: eventTitle });
    await occupiedApplication
      .getByRole("button", { name: "キャンセル" })
      .click();
    const cancellationDialog = page.getByRole("alertdialog", {
      name: "参加申請をキャンセルしますか？",
    });
    const cancellationReason = cancellationDialog.getByLabel("キャンセル理由");
    const cancellationReasonText = "E2E端末別テストのためキャンセルします。";
    await expect(async () => {
      await cancellationReason.fill(cancellationReasonText);
      await expect(cancellationReason).toHaveValue(cancellationReasonText);
    }).toPass({ timeout: 10_000 });
    const confirmCancellation = cancellationDialog.getByRole("button", {
      name: "申請を取り消す",
    });
    await expect(confirmCancellation).toBeEnabled();
    await confirmCancellation.click();
    await expect(
      page.getByText("参加申請をキャンセルしました。"),
    ).toBeVisible();

    await nav.getByRole("button", { name: "プロフィール" }).click();
    await page
      .getByRole("button", {
        name: "ログアウト", exact: true,
      })
      .click();
    await expect(page.getByRole("heading", { name: "ログイン" })).toBeVisible();
    await login(page, studentEmail(testInfo.project.name));
    await page
      .getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: /^活動/ })
      .click();
    const promotedApplication = page
      .locator(".application-item")
      .filter({ hasText: eventTitle });
    await expect(
      promotedApplication.getByText("主催者確認中", { exact: true }),
    ).toBeVisible();
    await expect(promotedApplication).not.toContainText("キャンセル待ち");
    await expectNoHorizontalOverflow(page);
  });

  test("student keeps check-in and survey drafts while switching activity views", async ({
    page,
  }, testInfo) => {
    const variant = projectVariant(testInfo.project.name);
    const checkInTitle = `E2E QR受付確認 ${variant}`;
    const surveyTitle = `E2E 開催後アンケート ${variant}`;
    await login(page, studentEmail(testInfo.project.name));
    await page
      .getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: /^活動/ })
      .click();
    const checkIn = page.getByLabel(`${checkInTitle}の受付コード`);
    const comment = page.getByLabel(`${surveyTitle}の感想`);
    const rating = page.getByLabel(`${surveyTitle}の満足度`);
    const views = page.getByRole("navigation", { name: "参加履歴の表示切り替え" });
    await checkIn.fill("246810");
    await views.getByRole("button", { name: "参加履歴", exact: true }).click();
    await comment.fill("活動画面を切り替えても感想の下書きを保持します。");
    await rating.selectOption("4");

    await views.getByRole("button", { name: "活動証明", exact: true }).click();
    await views.getByRole("button", { name: "参加予定", exact: true }).click();
    await expect(checkIn).toHaveValue("246810");
    await views.getByRole("button", { name: "参加履歴", exact: true }).click();
    await expect(comment).toHaveValue(
      "活動画面を切り替えても感想の下書きを保持します。",
    );
    await expect(rating).toHaveValue("4");
    await expectNoHorizontalOverflow(page);
  });

  test("survey submissions recover from failures and organizers can read all results", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(120_000);
    const suffix = projectSuffix(testInfo.project.name);
    const title = `E2E 開催後アンケート ${projectVariant(testInfo.project.name)}`;
    const errors: string[] = [];
    let reloaded = false;
    page.on("pageerror", (error) => {
      // WebKit reports cancelled emulator streams as page errors during reload.
      // The saved response and the organizer's actual reads are asserted below.
      const cancelledEmulatorStream =
        /^\/?127\.0\.0\.1:\d+\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel\?[^ ]+ due to access control checks\.$/;
      if (reloaded && testInfo.project.name === "webkit" &&
        cancelledEmulatorStream.test(error.message)) return;
      errors.push(error.message);
    });
    await installEngagementFailures(page);
    await login(page, studentEmail(testInfo.project.name));
    const nav = page.getByRole("navigation", { name: "メインナビゲーション" });
    await nav.getByRole("button", { name: /^活動/ }).click();
    await page.getByRole("navigation", { name: "参加履歴の表示切り替え" })
      .getByRole("button", { name: "参加履歴", exact: true }).click();
    const item = page.locator(".application-item").filter({ hasText: title });
    const comment = `送信失敗から復元した感想 ${suffix}`;
    await item.getByLabel(`${title}の満足度`).selectOption("4");
    await item.getByLabel(`${title}の感想`).fill(comment);
    await failEngagementOperation(page, "saveEventSurvey", "deferred");
    await item
      .getByRole("button", { name: "アンケートを送信", exact: true })
      .click();
    await expect(
      item.getByRole("button", { name: "送信中…", exact: true }),
    ).toBeDisabled();
    await expect(item.getByLabel(`${title}の感想`)).toBeDisabled();
    await item
      .getByRole("button", { name: "送信中…", exact: true })
      .evaluate((button) =>
        button.dispatchEvent(new MouseEvent("click", { bubbles: true })),
      );
    expect(
      await page.evaluate(() => window.engagementCalls?.saveEventSurvey),
    ).toBe(1);
    await rejectEngagementOperation(page);
    await expect(item.getByRole("alert")).toContainText(
      "検証用のsaveEventSurvey失敗",
    );
    await expect(item.getByLabel(`${title}の感想`)).toHaveValue(comment);
    await item
      .getByRole("button", { name: "アンケートを送信", exact: true })
      .click();
    await expect(item.getByText("アンケートを送信しました。")).toBeVisible();
    await expect(
      item.getByRole("button", { name: "回答済み", exact: true }),
    ).toBeDisabled();
    const saved = await readFirestoreDocument(
      `eventSurveys/event-e2e-a11y-survey-${suffix}/responses/student-e2e-${suffix}`,
    );
    expect(saved.fields?.rating?.integerValue).toBe("4");
    expect(saved.fields?.userId?.stringValue).toBe(`student-e2e-${suffix}`);
    reloaded = true;
    await page.reload();
    await nav.getByRole("button", { name: /^活動/ }).click();
    await page.getByRole("navigation", { name: "参加履歴の表示切り替え" })
      .getByRole("button", { name: "参加履歴", exact: true }).click();
    await expect(item.getByLabel(`${title}の満足度`)).toHaveValue("4");
    await expect(item.getByLabel(`${title}の感想`)).toHaveValue(comment);
    await expect(item.getByRole("button", { name: "回答済み" })).toBeDisabled();
    await nav.getByRole("button", { name: "プロフィール" }).click();
    await page
      .getByRole("button", { name: "ログアウト", exact: true })
      .click();
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", { name: /^イベント/ }).click();
    await page
      .locator(".managed-event-row")
      .filter({ hasText: title })
      .getByRole("button", { name: new RegExp(`^${escapeRegExp(title)}\\s`) })
      .click();
    await failEngagementOperation(page, "loadEventSurveySummary", "immediate");
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"回答",exact:true}).click();
    await page.locator(".event-survey-results > summary").click();
    const panel = page.getByRole("region", { name: "開催後アンケートの回答" });
    await expect(panel.getByRole("alert")).toContainText(
      "アンケートを取得できませんでした",
    );
    await clearEngagementFailure(page);
    await panel.getByRole("button", { name: "回答を再読み込み" }).click();
    await expect(panel.locator(".event-survey-summary")).toContainText("52件");
    await expect(panel.locator(".event-survey-summary")).toContainText("3.0 / 5");
    await expect(panel.locator(".event-survey-summary")).toContainText("2%");
    await expect(panel.getByText(comment, { exact: true })).toBeVisible();
    await expect(panel.locator(".event-survey-response-list > li")).toHaveCount(
      50,
    );
    await panel.getByRole("button", { name: "回答をさらに50件読み込む" }).click();
    await expect(panel.locator(".event-survey-response-list > li")).toHaveCount(
      52,
    );
    await expect(
      panel.getByText("追加ページのアンケート回答", { exact: true }),
    ).toBeVisible();
    await expect(panel).not.toContainText(`student-e2e-${suffix}`);
    await expectNoHorizontalOverflow(page);
    expect(errors).toEqual([]);
  });

  test("#307 opens an application notification and leaves unrelated items unread", async ({page}, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const uid = `student-late-${suffix}`;
    const eventId = `event-e2e-checkin-${suffix}`;
    const id = `entry_${suffix}_${testInfo.retry}`;
    const path = `notifications/${id}`;
    const fields = {
      recipientId:{stringValue:uid}, type:{stringValue:"application_updated"},
      targetType:{stringValue:"application"}, targetId:{stringValue:`${eventId}_${uid}`},
      title:{stringValue:"参加確定"}, body:{stringValue:"申込内容を確認してください"},
      isRead:{booleanValue:false}, createdAt:{timestampValue:new Date().toISOString()},
    };
    try {
      await writeFirestoreDocument(path, fields);
      await writeFirestoreDocument(path+"_other", fields);
      await login(page, uid+"@u-aizu.ac.jp", password, "/?push="+id);
      await expect(page.locator(".application-item").filter({hasText:"E2E 当日受付"})).toBeVisible();
      await expect.poll(async () => (await readFirestoreDocument(path)).fields?.isRead?.booleanValue).toBe(true);
      expect((await readFirestoreDocument(path+"_other")).fields?.isRead?.booleanValue).toBe(false);
      expect(new URL(page.url()).searchParams.has("push")).toBe(false);
    } finally {
      await deleteFirestoreDocument(path);
      await deleteFirestoreDocument(path+"_other");
    }
  });

  test("confirmed participant can check in during the event window", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const suffix = projectSuffix(testInfo.project.name);
    const variant = projectVariant(testInfo.project.name);
    const eventTitle = `E2E 当日受付 ${variant}`;
    await login(page, `student-late-${suffix}@u-aizu.ac.jp`,password,
      `/?checkInEvent=event-e2e-checkin-${suffix}&checkInCode=654321`);
    const applicationItem = page
      .locator(".application-item")
      .filter({ hasText: eventTitle });
    const input = applicationItem.getByRole("textbox", {name: `${eventTitle}の受付コード`});
    const submit = applicationItem.getByRole("button", {name: "受付する"});
    await expect(input).toHaveValue("654321");
    await input.fill("123");
    await submit.click();
    await expect(applicationItem.getByRole("alert")).toContainText("6桁");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    expect((await submit.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await input.fill("６５４３２１");
    await expect(input).toHaveValue("654321");
    expect(new URL(page.url()).searchParams.has("checkInCode")).toBe(false);
    await applicationItem.getByRole("button", { name: "受付する" }).click();

    await expect(
      page.getByText("受付が完了しました。活動実績へ反映します。"),
    ).toBeVisible();
    await expect(applicationItem.getByText("出席確認済み")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("suspended student cannot check in with a valid code", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = `student-suspended-checkin-${suffix}`;
    const eventId = `event-suspended-checkin-${suffix}`;
    await login(page, `${studentId}@u-aizu.ac.jp`);

    const response = await callEmulatedFunction(page, "checkInToEvent", {
      eventId,
      code: "112233",
    });
    expect(response.ok).toBe(false);
    expect(response.body.error?.status).toBe("PERMISSION_DENIED");
    const application = await readFirestoreDocument(
      `eventApplications/${eventId}_${studentId}`,
    );
    expect(application.fields?.status?.stringValue).toBe("confirmed");
  });

  test("deleting a chat message removes its readable edit history", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const studentId = `student-message-delete-${suffix}`;
    const roomId = `message-delete-${suffix}`;
    await login(page, `${studentId}@u-aizu.ac.jp`);

    const response = await callEmulatedFunction(page, "manageChatMessage", {
      roomId,
      messageId: "delete-target",
      action: "delete",
    });
    expect(response).toMatchObject({
      ok: true,
      body: { result: { status: "deleted" } },
    });
    const message = await readFirestoreDocument(
      `chatRooms/${roomId}/messages/delete-target`,
    );
    expect(message.fields?.text?.stringValue).toBe(
      "このメッセージは削除されました。",
    );
    expect(message.fields?.editHistory).toBeUndefined();
    expect(message.fields?.editedAt).toBeUndefined();
  });

  test("event chat provisioning preserves an existing room on trigger retry", async ({
    page: _page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `event-trigger-idempotency-${suffix}`;
    const roomId = `event_${eventId}`;
    const eventFields = {
      title: { stringValue: `E2E トリガー再実行 ${suffix}` },
      organizationName: { stringValue: "E2E主催団体" },
      createdBy: { stringValue: `org-e2e-${suffix}` },
    };
    await writeFirestoreDocument(`events/${eventId}`, eventFields);
    await expect
      .poll(async () => {
        try {
          const room = await readFirestoreDocument(`chatRooms/${roomId}`);
          return room.fields?.status?.stringValue;
        } catch {
          return undefined;
        }
      })
      .toBe("active");
    await writeFirestoreDocument(
      `chatRooms/${roomId}`,
      {
        lastMessageText: { stringValue: "既存会話を保持" },
        memberCount: { integerValue: "7" },
      },
      ["lastMessageText", "memberCount"],
    );

    await deleteFirestoreDocument(`events/${eventId}`);
    await writeFirestoreDocument(`events/${eventId}`, eventFields);
    await expect
      .poll(async () => {
        const room = await readFirestoreDocument(`chatRooms/${roomId}`);
        return {
          lastMessageText: room.fields?.lastMessageText?.stringValue,
          memberCount: room.fields?.memberCount?.integerValue,
        };
      })
      .toEqual({ lastMessageText: "既存会話を保持", memberCount: "7" });
  });

  test("student can manage notifications, saved events, profile, calendar, and reports", async ({
    page,
  }, testInfo) => {
    const variant = projectVariant(testInfo.project.name);
    const suffix = projectSuffix(testInfo.project.name);
    const eventTitle = `E2E 追加募集イベント ${variant}`;
    await login(page, `student-profile-${suffix}@u-aizu.ac.jp`);

    await page.getByTitle("通知").click();
    const notificationPanel = page.getByRole("complementary", {
      name: "通知",
    });
    await expect(notificationPanel).toBeVisible();
    await notificationPanel
      .getByRole("button", { name: "すべて既読" })
      .click();
    await expect(notificationPanel.locator(".notification-item.unread")).toHaveCount(0);
    await notificationPanel
      .getByRole("button", { name: /E2E 通知 E2E通知本文/ })
      .click();
    await expect(page.getByRole("dialog", { name: eventTitle })).toBeVisible();
    await page.keyboard.press("Escape");

    await openSearch(page);
    await page
      .getByRole("textbox", { name: "イベントを検索" })
      .fill(eventTitle);
    const saveEventButton = page.getByRole("button", {
      name: new RegExp(`^${escapeRegExp(eventTitle)}を(?:保存|保存から削除)$`),
    });
    if ((await saveEventButton.getAttribute("aria-pressed")) !== "true") {
      await saveEventButton.click();
    }
    await page
      .locator("summary")
      .filter({ hasText: "検索条件を保存" })
      .click();
    await page.getByRole("button", { name: "この条件を保存" }).click();
    await expect(
      page.getByText(
        "検索条件を保存しました。条件に合う新着イベントを通知します。",
      ),
    ).toBeVisible();

    await page
      .getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: "プロフィール" })
      .click();
    const savedEvent = page
      .locator(".saved-event-list")
      .getByRole("button", { name: new RegExp(eventTitle) });
    await expect(savedEvent).toBeVisible();

    await page.getByRole("button", { name: /通知設定/ }).click();
    const newEventPreference = page.getByLabel("新着イベント");
    await newEventPreference.scrollIntoViewIfNeeded();
    await expect(newEventPreference).toBeEnabled();
    if (await newEventPreference.isChecked()) {
      await newEventPreference.uncheck();
    }
    await expect(newEventPreference).not.toBeChecked();

    await page.getByRole("button", { name: "編集" }).click();
    await page
      .getByLabel("今やっていること（任意）")
      .fill("E2Eプロフィール更新済み");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    await expect(page.getByText("プロフィールを更新しました。")).toBeVisible();
    await expect(page.getByText("E2Eプロフィール更新済み")).toBeVisible();

    await page
      .getByRole("button", { name: "利用規約", exact: true })
      .click();
    await expect(page.getByRole("dialog", { name: "利用規約" })).toBeVisible();
    await page.keyboard.press("Escape");

    await savedEvent.click();
    await expect(page.getByRole("dialog", { name: eventTitle })).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Googleカレンダー/ }),
    ).toHaveAttribute(
      "href",
      /https:\/\/calendar\.google\.com\/calendar\/render\?/,
    );
    const calendarDownloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Appleカレンダー" }).click();
    const calendarDownload = await calendarDownloadPromise;
    expect(
      normalizeBrowserDownloadFilename(calendarDownload.suggestedFilename()),
    ).toBe(normalizeBrowserDownloadFilename(`${eventTitle}.ics`));
    await page.getByRole("button", { name: "掲載を通報" }).click();
    const reportDialog = page.getByRole("dialog", { name: "通報する" });
    await reportDialog
      .getByLabel("詳細（任意）")
      .fill(`${variant}の通報完了動線を確認します。`);
    await reportDialog.getByRole("button", { name: "通報を送信" }).click();
    await expect(
      page.getByText("通報を受け付けました。運営が確認します。"),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("student can view a certificate and manage an account deletion request", async ({
    page,
  }, testInfo) => {
    const variant = projectVariant(testInfo.project.name);
    const suffix = projectSuffix(testInfo.project.name);
    await login(page, `student-account-${suffix}@u-aizu.ac.jp`);
    await page
      .getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: /^活動/ })
      .click();
    await page.getByRole("button", { name: "活動証明" }).click();
    await expect(page.getByText("証明済み活動")).toBeVisible();
    await page.getByRole("button", { name: "証明書を表示・共有" }).click();
    const certificate = page.getByRole("dialog", { name: "活動証明書" });
    await expect(certificate).toBeVisible();
    await expect(certificate.getByText(`AC-account-${suffix}`)).toBeVisible();
    await page.keyboard.press("Escape");
    await page
      .getByRole("navigation", { name: "メインナビゲーション" })
      .getByRole("button", { name: "プロフィール" })
      .click();
    // Focus immediately on mount, before the dialog's deferred initial focus.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const field = document.querySelector<HTMLTextAreaElement>(".action-reason-dialog textarea");
        if (!field) return;
        observer.disconnect();
        field.focus();
      });
      observer.observe(document.body, {subtree:true, childList:true});
    });
    await page.getByRole("button", { name: "退会を申請する" }).click();
    const deletionDialog = page.getByRole("alertdialog", {
      name: "退会・データ削除を申請",
    });
    const reason = deletionDialog.getByLabel("退会理由・削除に関する連絡");
    await expect(reason).toBeVisible();
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(reason).toBeFocused();
    const reasonText = `${variant}でアプリ内退会申請を確認します。`;
    await reason.fill(reasonText);
    await expect(reason).toHaveValue(reasonText);
    await deletionDialog
      .getByRole("button", { name: "削除を申請する" })
      .click();
    await expect(page.getByText("退会・データ削除を申請中")).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: "申請を取り消す" }).click();
    await page
      .getByRole("alertdialog", { name: "退会申請を取り消しますか？" })
      .getByRole("button", { name: "申請を取り消す" })
      .click();
    await expect(page.getByText("退会申請を取り消しました。")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "退会を申請する" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("organization can view its dashboard, applicants, and messages", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(90_000);
    await installChatSendFailures(page);
    const variant = projectVariant(testInfo.project.name);
    const eventChatTitle = `E2E 全体チャットイベント ${variant}`;
    const dashboardEventTitle = `E2E 地域交流会 ${variant}`;
    await login(page, organizationEmail(testInfo.project.name));

    await page
      .getByRole("button", { name: "ダッシュボードのホームへ戻る" })
      .click();
    await page.getByRole("button", { name: /^イベント/ }).click();
    await expect(
      page.getByRole("heading", { name: "登録したイベント" }),
    ).toBeVisible();
    await page.getByRole("textbox", {name: "企画したイベントを検索"}).fill(dashboardEventTitle);
    await expect(
      page.getByRole("button", {
        name: new RegExp(`${escapeRegExp(dashboardEventTitle)} .* 公開中`),
      }),
    ).toBeVisible();

    await page
      .getByRole("button", {
        name: new RegExp(`${escapeRegExp(dashboardEventTitle)} .* 公開中`),
      })
      .click();
    await expect(
      page.getByRole("heading", { name: "参加者一覧" }),
    ).toBeVisible();
    const dashboardApplicant = page
      .locator(".applicant-row")
      .filter({ hasText: "E2E 学生" });
    await expect(dashboardApplicant).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByRole("button", { name: "承認", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "見送り" }).click();
    await expect(
      page.getByRole("alertdialog", { name: "参加申請を見送りますか？" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await page.getByRole("button", { name: /団体ホーム/ }).click();
    await page.getByRole("button", { name: /^全体チャット/ }).click();
    const mobileChatBack = page.getByRole("button", {
      name: "チャット一覧へ戻る",
    });
    if (await mobileChatBack.isVisible()) await mobileChatBack.click();
    await page.locator(".conversation-item").filter({ hasText: eventChatTitle }).click();
    await expect(
      page.locator(".chat-panel-title").getByText(eventChatTitle),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "全体チャットにメッセージを送る" }),
    ).toBeVisible();
    await verifyChatDraftRecovery(
      page,
      `主催者 ${projectSuffix(testInfo.project.name)}`,
      async () => {
        await page.getByRole("button", { name: /団体ホーム/ }).click();
        await page.getByRole("button", { name: /^全体チャット/ }).click();
      },
    );
    const messageKey = `${projectSuffix(testInfo.project.name)}-${testInfo.retry}`;
    const organizationMessage = `主催者からの送信 ${messageKey}`;
    const composer = page.getByRole("textbox", { name: "全体チャットにメッセージを送る" });
    await composer.fill(organizationMessage);
    await expect(composer).toHaveValue(organizationMessage);
    await page.getByRole("button", { name: "メッセージを送信" }).click();
    await expect(page.locator(".chat-message p", { hasText: organizationMessage })).toBeVisible();
    await expect(composer).toHaveValue("");
    const attachmentName = `organizer-note-${messageKey}.txt`;
    await expect(page.locator(".chat-composer input[type=file]")).toBeEnabled();
    const [upload] = await Promise.all([
      page.waitForResponse(response => response.request().method() === "POST" &&
        response.url().endsWith("/sendChatAttachment"), {timeout: 40_000}),
      page.locator(".chat-composer input[type=file]").setInputFiles({
        name: attachmentName,
        mimeType: "text/plain",
        buffer: Buffer.from("Organizer attachment test"),
      }),
    ]);
    expect(upload.ok(), `添付の送信応答 ${upload.status()}`).toBe(true);
    await expect(page.getByRole("link", { name: attachmentName, exact: true }))
      .toBeVisible({timeout: 20_000});
    await page
      .getByRole("button", { name: "固定メッセージ・お知らせを編集" })
      .click();
    await page.getByLabel("固定メッセージ").fill("受付は18:00からです。");
    await page
      .getByLabel("主催者からのお知らせ")
      .fill("雨天時は講義棟ロビーに集合します。");
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.getByText("受付は18:00からです。")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("#124 #127 #135 #207 #208 locks the submitted poll and retains unsaved targets", async ({page}, testInfo) => {
    testInfo.setTimeout(60000);
    const eventTitle = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name:/^イベント/}).click();
    await page.getByRole("textbox", {name:"企画したイベントを検索"}).fill(eventTitle);
    await page.getByRole("button", {name:new RegExp(escapeRegExp(eventTitle)+" .* 公開中")}).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"回答",exact:true}).click();
    const tools = page.getByRole("region", {name:"募集案内と追加アンケート"});
    await tools.getByText("募集対象と未回答者への案内",{exact:true}).click();
    await expect(tools.getByText(/申込済み .*人・不参加/)).toBeVisible();
    const targets = tools.getByLabel(/募集案内用ID/);
    await targets.fill("draft-id");
    await tools.getByText("追加アンケートを作成",{exact:true}).click();
    const form = tools.locator("form");
    await form.getByLabel("タイトル").fill("回答の確認");
    await form.getByLabel(/回答期限/).fill(new Date(Date.now()+86400000).toISOString().slice(0,16));
    await form.getByLabel("設問",{exact:true}).fill("希望日");
    await form.getByLabel(/選択肢/).fill("月曜\n火曜");
    await form.getByRole("button", {name:"内容を確認",exact:true}).click();
    await expect(form.getByText("配信内容をプレビュー",{exact:true})).toBeFocused();
    const confirm = form.getByRole("checkbox");
    const submit = form.getByRole("button", {name:"配信",exact:true});
    await expect(submit).toBeDisabled();
    await form.getByRole("combobox",{name:"対象",exact:true}).selectOption("applicants");
    await confirm.check();
    await expect(submit).toBeEnabled();
    // Persist only a mock poll in this browser, with a lost first response.
    let saved: Record<string, unknown> | undefined;
    const initialDelivery = Promise.withResolvers<void>();
    const nextDelivery = Promise.withResolvers<void>();
    const previousRoster = Promise.withResolvers<void>();
    await page.route("**/eventQuestionnaires", async route => {
      if(route.request().method() !== "POST") return route.continue();
      const data=route.request().postDataJSON().data;
      if(data.action==="pollCreate") {
        if(!saved) {
          saved={...data, id:data.pollId, eventTitle, startAt:Date.now(), pending:true};
          await initialDelivery.promise;
          return route.abort("failed");
        }
        saved={...data, id:data.pollId, eventTitle, startAt:Date.now(), pending:false};
        await nextDelivery.promise;
        return route.fulfill({json:{result:{sent:1}}});
      }
      if (data.action === "recruitmentSave" && data.previousEventId) {
        await previousRoster.promise;
        return route.fulfill({json:{result:{targets:["other-event-id"]}}});
      }
      if (data.action === "pollResume") {
        saved = {...saved, pending:false};
        return route.fulfill({json:{result:{sent:1}}});
      }
      if(data.action==="pollGet") return route.fulfill({json:{result:saved}});
      if(data.action==="pollSummary") return route.fulfill({json:{result:{responses:[],count:1}}});
      if(data.action==="pollRemind") return route.fulfill({json:{result:{sent:1}}});
      return route.continue();
    });
    const source = tools.getByLabel("参照する前回のイベント");
    await source.selectOption({index:1});
    const loadSource = tools.getByRole("button", {name:"前回の対象を読み込む"});
    await loadSource.click();
    await expect(loadSource).toBeDisabled();
    await source.selectOption({index:2});
    previousRoster.resolve();
    await expect(loadSource).toBeEnabled();
    await expect(tools.getByRole("button", {name:"現在の入力に追加"})).toHaveCount(0);
    await expect(tools.getByRole("button", {name:"前回の対象で置き換え"})).toHaveCount(0);
    await expect(targets).toHaveValue("draft-id");
    await submit.click();
    await expect(form.getByLabel("タイトル")).toBeDisabled();
    await expect(form.getByLabel("設問", {exact:true})).toBeDisabled();
    await expect.poll(() => saved?.title).toBe("回答の確認");
    await expect(targets).toBeEnabled();
    await targets.fill("draft-id\nnew-during-delivery");
    initialDelivery.resolve();
    await expect(tools.getByRole("alert")).toContainText("回答の確認");
    await expect(form.getByLabel("タイトル")).toHaveValue("回答の確認");
    await tools.getByRole("button", {name:"未送信の通知を再開"}).click();
    await expect(tools.getByRole("status").filter({hasText:"回答の確認"})).toBeVisible();
    await expect(confirm).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await expect(tools.getByText("配信対象　有効な申込者全員",{exact:true})).toBeVisible();
    await expect(tools.getByText(new RegExp(escapeRegExp(eventTitle)+" .*開催"))).toBeVisible();
    await tools.getByRole("button",{name:"未回答者に再通知"}).click();
    await expect(tools.getByText(/1人に再通知しました/)).toBeVisible();
    await expect(targets).toHaveValue("draft-id\nnew-during-delivery");
    const polls = tools.getByLabel("追加アンケート",{exact:true});
    await polls.selectOption("");
    await expect(polls.locator("option").filter({hasText:"回答の確認"})).toHaveCount(1);
    await tools.getByRole("button",{name:"入力内容を別のアンケートとして使う"}).click();
    await form.getByLabel("タイトル").fill("別の調整");
    await expect(submit).toBeDisabled();
    await confirm.check();
    await submit.click();
    await expect(form.getByLabel("タイトル")).toBeDisabled();
    await expect.poll(() => saved?.title).toBe("別の調整");
    nextDelivery.resolve();
    await expect(tools.getByRole("status").filter({hasText:"別の調整"})).toBeVisible();
    await expect(form.getByLabel("タイトル")).toHaveValue("");
  });

  test("#210 #211 preserves saved values while dependent data is reloaded", async ({page}, testInfo) => {
    const eventTitle = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
    const deadline = Date.now() + 86400000;
    const poll = {id: "test-reminder", title: "通知予約", eventTitle, deadline,
      questions: [{kind: "text", label: "連絡", options: []}], audience: "confirmed"};
    const settings = {targets: ["old-id"], applied: 0, notComing: 0, missing: 1, preview: ["old-id"], open: true};
    const refresh = Promise.withResolvers<void>();
    const saveReminder = Promise.withResolvers<void>();
    const cancelReminder = Promise.withResolvers<void>();
    let savedTargets = false;
    let reminderAt: number | null = null;
    await page.route("**/eventQuestionnaires", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      const result = async (value: unknown) => route.fulfill({json:{result:value}});
      switch (data.action) {
        case "recruitmentList":
          if (!savedTargets) return result(settings);
          await refresh.promise;
          return route.fulfill({status:503,json:{error:{status:"UNAVAILABLE",message:"集計の再取得に失敗しました"}}});
        case "recruitmentSave":
          savedTargets = true;
          return result({targets: data.targets});
        case "pollPage": return result({polls:[poll],next:null});
        case "pollGet": return result({...poll,reminderAt});
        case "pollSummary": return result({responses:[],count:1});
        case "pollSetReminder":
          if (data.at === null) {
            await cancelReminder.promise;
            return route.fulfill({status:503,json:{error:{status:"UNAVAILABLE",message:"予約の解除に失敗しました"}}});
          }
          await saveReminder.promise;
          reminderAt = data.at;
          return result({ok:true});
        default: return route.continue();
      }
    });
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name:/^イベント/}).click();
    await page.getByRole("textbox", {name:"企画したイベントを検索"}).fill(eventTitle);
    await page.getByRole("button", {name:new RegExp(escapeRegExp(eventTitle)+" .* 公開中")}).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"回答",exact:true}).click();
    const tools = page.getByRole("region", {name:"募集案内と追加アンケート"});
    await tools.getByText("募集対象と未回答者への案内", {exact:true}).click();
    const targets = tools.getByLabel(/募集案内用ID/);
    await expect(targets).toHaveValue("old-id");
    await targets.fill("new-id");
    await tools.getByRole("button", {name:"募集対象を保存"}).click();
    const remind = tools.getByRole("button", {name:"未回答者に再案内",exact:true});
    await expect(remind).toBeDisabled();
    await expect(targets).toHaveValue("new-id");
    refresh.resolve();
    await expect(tools.getByRole("alert")).toBeVisible();
    await expect(targets).toHaveValue("new-id");

    await tools.getByRole("combobox", {name:"追加アンケート"}).selectOption(poll.id);
    await tools.getByText("締切前の自動リマインド", {exact:true}).click();
    const time = tools.getByLabel("通知予定（日本時間）");
    const date = new Date(Date.now() + 12 * 3600000).toISOString().slice(0,16);
    await time.fill(date);
    await expect(tools.getByText("通知予定の変更は未保存です。")).toBeVisible();
    await tools.getByRole("button", {name:"予約を保存"}).click();
    await expect(time).toBeDisabled();
    saveReminder.resolve();
    await expect(tools.getByText(/予約中/)).toBeVisible();
    await expect(time).toHaveValue(date);
    await expect(time).toBeEnabled();
    const nextDate = new Date(Date.now() + 13 * 3600000).toISOString().slice(0,16);
    await time.fill(nextDate);
    await tools.getByRole("button", {name:"予約を解除"}).click();
    await expect(time).toBeDisabled();
    cancelReminder.resolve();
    await expect(tools.getByRole("region", { name: "アンケートの集計とリマインド" })
      .getByRole("alert")).toBeVisible();
    await expect(time).toHaveValue(nextDate);
    await expect(tools.getByText(/予約中/)).toBeVisible();
  });

  test("#238 preserves a second questionnaire draft while the first answer is saving", async ({page}, testInfo) => {
    await page.setViewportSize({width: 320, height: 568});
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `event-e2e-open-${suffix}`;
    const notificationId = `poll-answer-scope-${suffix}-${testInfo.retry}`;
    const deadline = Date.now() + 86_400_000;
    const polls = ["first", "second"].map(id => ({
      id, title: "確認 " + id, eventTitle: "回答の切替", deadline, audience: "confirmed",
      questions: [{kind: "text", label: "連絡事項", options: []}],
    }));
    let answerUnavailable = true;
    let olderUnavailable = true;
    const saved = new Map<string, string[]>();
    const saving = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await page.route("**/eventQuestionnaires", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      if (data.eventId !== eventId) return route.continue();
      const result = (value: unknown) => route.fulfill({json: {result: value}});
      switch (data.action) {
        case "pollPage":
          if (data.after && olderUnavailable) return route.fulfill({status: 503, json: {error: {status: "UNAVAILABLE"}}});
          return result(data.after ? {polls: [], next: null} : {polls, next: "older"});

        case "pollGet": return result(polls.find(poll => poll.id === data.pollId));
        case "pollAnswer":
          if (answerUnavailable) return route.fulfill({status: 503, json: {error: {status: "UNAVAILABLE"}}});
          return result({answers: saved.get(data.pollId) ?? null});
        case "pollRespond": {
          started.resolve();
          await saving.promise;
          saved.set(data.pollId, data.answers);
          return result({ok: true});
        }
        default: return route.continue();
      }
    });
    await writeFirestoreDocument(`notifications/${notificationId}`, {
      recipientId: {stringValue: `student-e2e-${suffix}`}, targetId: {stringValue: eventId},
      targetType: {stringValue: "event_poll"}, noticeId: {stringValue: "first"},
      title: {stringValue: "追加アンケート"}, createdAt: {timestampValue: new Date().toISOString()},
    });
    try {
      await login(page, studentEmail(testInfo.project.name), password, `/?push=${notificationId}`);
      const dialog = page.getByRole("dialog", {name: "追加アンケート"});
      const answers = dialog.getByRole("textbox", {name: "連絡事項"});
      const picker = dialog.getByRole("combobox", {name: "追加アンケート"});
      await expect(dialog.getByRole("alert").filter({hasText: "保存済みの回答を取得できませんでした"})).toBeVisible();
      answerUnavailable = false;
      await dialog.getByRole("button", {name: /保存済みの回答.*再試行/}).click();
      const save = dialog.getByRole("button", {name: "回答を保存"});
      await save.click();
      await expect(dialog.getByRole("alert")).toContainText("設問1");
      await expect(answers).toBeFocused();
      expect((await save.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await answers.fill("最初の回答");
      await save.click();
      await started.promise;
      await picker.selectOption("second");
      await expect(answers).toHaveValue("");
      await expect(answers).toBeEnabled();
      await answers.fill("次の回答の下書き");
      await dialog.getByRole("button", {name: "過去のアンケートを読み込む"}).click();
      await expect(dialog.getByRole("alert").filter({hasText: "追加のアンケートを取得できませんでした"})).toBeVisible();
      await expect(answers).toHaveValue("次の回答の下書き");
      olderUnavailable = false;
      await dialog.getByRole("button", {name: /追加のアンケート.*再試行/}).click();
      await expect(dialog.getByRole("button", {name: /追加のアンケート.*再試行/})).toBeHidden();
      saving.resolve();
      await expect.poll(() => saved.get("first")).toEqual(["最初の回答"]);
      await expect(answers).toHaveValue("次の回答の下書き");
      await picker.selectOption("first");
      await expect(answers).toHaveValue("最初の回答");
      // #320 #331 A failed re-read must retain the newly committed answer.
      answerUnavailable = true;
      await answers.fill("保存直後の訂正");
      await save.click();
      await expect(dialog.getByRole("button", {name:/保存済みの回答.*再試行/})).toBeVisible();
      await expect(answers).toHaveValue("保存直後の訂正");
      await expect(save).toBeDisabled();
      answerUnavailable = false;
      await dialog.getByRole("button", {name:/保存済みの回答.*再試行/}).click();
      await expect(answers).toBeEnabled();
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await picker.selectOption("second");
      await expect(answers).toHaveValue("次の回答の下書き");
    } finally {
      saving.resolve();
      await deleteFirestoreDocument(`notifications/${notificationId}`);
    }
  });

  test("#212 suspends organizer poll reads while hidden and avoids overlapping refreshes", async ({page}, testInfo) => {
    const deadline = Date.now() + 86_400_000;
    let firstPageCalls = 0;
    const completeRefresh = Promise.withResolvers<void>();
    await page.addInitScript(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable:true, get:() => document.documentElement?.dataset.testVisibility ?? "visible",
      });
    });
    await page.route("**/eventQuestionnaires", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      if (data.action !== "pollWorkloadPage") return route.continue();
      if (!data.after && ++firstPageCalls === 2) await completeRefresh.promise;
      return route.fulfill({json:{result:{
        items:[{id:data.after ? "two" : "one", title:data.after ? "第2ページ・取得" + firstPageCalls + "回目" : "第1ページ", deadline, answered:0, total:1}],
        next:data.after ? null : "two",
      }}});
    });
    await page.clock.install();
    const eventTitle = `E2E 地域交流会 ${projectVariant(testInfo.project.name)}`;
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", {name:/^イベント/}).click();
    await page.getByRole("textbox", {name:"企画したイベントを検索"}).fill(eventTitle);
    await page.getByRole("button", {name:new RegExp(escapeRegExp(eventTitle)+" .* 公開中")}).click();
    await page.getByRole("navigation", {name:"イベント管理"}).getByRole("button", {name:"概要",exact:true}).click();
    await expect(page.getByRole("button", {name:/第2ページ/})).toBeVisible();
    const changeVisibility = async (visibility: "hidden" | "visible") => page.evaluate(value => {
      document.documentElement.dataset.testVisibility = value;
      document.dispatchEvent(new Event("visibilitychange"));
    }, visibility);
    await changeVisibility("visible");
    await page.clock.fastForward(60_000);
    expect(firstPageCalls).toBe(1);
    await changeVisibility("hidden");
    await page.clock.fastForward(60_000);
    await page.clock.fastForward(60_000);
    expect(firstPageCalls).toBe(1);
    await changeVisibility("visible");
    await expect.poll(() => firstPageCalls).toBe(2);
    await page.clock.fastForward(60_000);
    await changeVisibility("visible");
    expect(firstPageCalls).toBe(2);
    completeRefresh.resolve();
    await expect(page.getByRole("button", {name:/第2ページ/})).toBeVisible();
  });

  test("#213 keeps earlier pending polls when the next event page fails", async ({page}, testInfo) => {
    await page.route(/\/src\/repositories\/studentRepository\.ts(?:\?.*)?$/, async route => {
      const response = await route.fetch();
      const source = await response.text();
      const original = "export const subscribeStudentApplications =";
      expect(source).toContain(original);
      await route.fulfill({response,body:source.replace(original,"const subscribeRealApplications =") + `
        export const subscribeStudentApplications = (uid, onValue, onError, limit, onHasMore, onCache) =>
          subscribeRealApplications(uid, (apps) => {
            onValue(Array.from({length:31}, (_, i) => ({
              ...apps[0], id:"example-app-" + i, eventId:"example-event-" + i, status:"confirmed",
              latestChangeImportant:false,
            })));
          }, onError, limit, onHasMore, onCache);
      `});
    });
    let retry = false;
    const requested: string[][] = [];
    const deadline = Date.now() + 86_400_000;
    await page.route("**/eventQuestionnaires", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON().data;
      if (data.action !== "pendingPolls") return route.continue();
      requested.push(data.eventIds);
      const second = data.eventIds.includes("example-event-30");
      if (second && !retry) {
        return route.fulfill({status:503,json:{error:{status:"UNAVAILABLE",message:"ページ取得失敗"}}});
      }
      return route.fulfill({json:{result:[{
        id:"question", eventId:second ? "example-event-30" : "example-event-0",
        title:second ? "追加の回答先" : "取得済みの回答先", eventTitle:"表示確認",
        deadline:deadline + (second ? 0 : 60_000),
      }]}});
    });
    await login(page, studentEmail(testInfo.project.name));
    const region = page.getByRole("region", {name:"対応が必要なイベント"});
    const first = region.getByRole("button", {name:/取得済みの回答先/});
    await expect(first).toBeEnabled();
    await region.getByRole("button", {name:"他の参加先の未回答を探す"}).click();
    await expect(region.getByRole("status")).toBeVisible();
    await expect(first).toBeEnabled();
    retry = true;
    await region.getByRole("button", {name:"再試行"}).click();
    await expect(region.getByRole("status")).toHaveCount(0);
    await expect(region.getByRole("button", {name:/の回答先/})).toHaveText([/追加の回答先/, /取得済みの回答先/]);
    expect(requested.map(ids => ids.length)).toEqual([30, 1, 1]);
    expect(requested[1]).toEqual(requested[2]);
    const nav = page.getByRole("navigation", {name:"メインナビゲーション"});
    await nav.getByRole("button", {name:"探す", exact:true}).click();
    await nav.getByRole("button", {name:"ホーム", exact:true}).click();
    await expect(first).toBeEnabled();
    expect(requested).toHaveLength(3);
  });

  test("organization can complete participant management and reporting flows", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(120_000);
    const variant = projectVariant(testInfo.project.name);
    const suffix = projectSuffix(testInfo.project.name);
    const baseId = "event-e2e-participant-management-" + suffix;
    const eventId = testInfo.retry ? baseId + "-retry-" + testInfo.retry : baseId;
    const eventPath = "events/" + eventId;
    const eventTitle = `E2E 参加者管理 ${variant}` + (testInfo.retry ? " 再試行" + testInfo.retry : "");
    const applicationId = eventId + "_student-late-" + suffix;
    const applicationPath = "eventApplications/" + applicationId;
    if (testInfo.retry) {
      const seed = await readFirestoreDocument("testFixtures/" + baseId);
      const row = await readFirestoreDocument("testFixtures/" + baseId + "_student-late-" + suffix);
      await writeFirestoreDocument(eventPath, {...seed.fields, title:{stringValue:eventTitle}});
      await writeFirestoreDocument(applicationPath, {...row.fields, id:{stringValue:applicationId},
        eventId:{stringValue:eventId},eventTitle:{stringValue:eventTitle}});
    }
    expect((await readFirestoreDocument(eventPath)).fields?.status?.stringValue).toBe("published");
    const studentName = `E2E 後参加 ${variant}`;
    await login(page, organizationEmail(testInfo.project.name));
    await page.getByRole("button", { name: /^イベント/ }).click();

    const managedEvent = page
      .locator(".managed-event-row")
      .filter({ hasText: eventTitle });
    await managedEvent
      .getByRole("button", {
        name: new RegExp(`^${escapeRegExp(eventTitle)}\\s`),
      })
      .click();
    const management = page.getByRole("navigation", {name:"イベント管理"});
    await management.getByRole("button", {name:"受付",exact:true}).click();
    const qrCode = page.locator(".check-in-qr");
    await expect(qrCode).toBeVisible();
    await expect(qrCode).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect
      .poll(() =>
        qrCode.evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(280);
    const {fields} = await readFirestoreDocument(eventPath);
    const start = Date.parse(fields?.startAt?.timestampValue ?? "");
    expect(Number.isFinite(start)).toBe(true);
    const now = start + 30 * 60_000;
    const setCheckInTime = async (offset: number) => {
      await page.clock.setFixedTime(now + offset);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    };
    await setCheckInTime(-4 * 3600000);
    await expect(qrCode).toHaveCount(0);
    await expect(page.getByText("受付開始時刻になるとQRと受付コードを配布できます。")).toBeVisible();
    await setCheckInTime(0);
    await expect(qrCode).toBeVisible();
    await setCheckInTime(27 * 3600000);
    await expect(qrCode).toHaveCount(0);
    await expect(page.getByText("QR・コード受付は終了しました。")).toBeVisible();
    await setCheckInTime(0);
    await management.getByRole("button", {name:"参加者",exact:true}).click();
    const applicant = page
      .locator(".applicant-row")
      .filter({ hasText: studentName });
    await expect(applicant).toBeVisible();
    const savedField = async (name:string) =>
      (await readFirestoreDocument(applicationPath)).fields?.[name]?.stringValue;
    const organizerNote = applicant.getByLabel(`${studentName}さんの運営メモ`);
    const expectedOrganizerNote = `${variant}の運営メモ-${testInfo.retry}`;
    if ((await organizerNote.inputValue()) !== expectedOrganizerNote) {
      await organizerNote.fill(expectedOrganizerNote);
      await organizerNote.press("Tab");
      await expect.poll(() => savedField("organizerNote"), {timeout:25_000}).toBe(expectedOrganizerNote);
      await expect(organizerNote).toHaveValue(expectedOrganizerNote);
    } else {
      await expect(organizerNote).toHaveValue(expectedOrganizerNote);
    }

    const pendingStatus = applicant.getByText("主催者確認中");
    if (await pendingStatus.isVisible()) {
      await applicant.getByLabel(`${studentName}さんを選択`).check();
      await page.getByRole("button", { name: "選択を承認" }).click();
      await page.getByRole("button", { name: "承認する",exact:true }).click();
      await expect.poll(() => savedField("status"), {timeout:25_000}).toBe("confirmed");
      await expect(applicant).toContainText("参加確定");
    }

    const confirmedStatus = applicant.getByText("参加確定");
    if (await confirmedStatus.isVisible()) {
      await applicant.getByLabel(`${studentName}さんを選択`).check();
      await page.getByRole("button", { name: "選択を出席" }).click();
      await expect.poll(() => savedField("status"), {timeout:25_000}).toBe("attended");
    }
    await expect(applicant).toContainText("活動実績済み");

    await page.getByRole("button", { name: "レポート出力" }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /CSVを保存/ }).click();
    const download = await downloadPromise;
    expect(normalizeBrowserDownloadFilename(download.suggestedFilename())).toBe(
      normalizeBrowserDownloadFilename(`${eventTitle}-参加者レポート.csv`),
    );
    await expect(
      page.getByText("参加者レポートを出力しました。"),
    ).toBeVisible();

    await page.getByRole("button", { name: /団体ホーム/ }).click();
    await page.getByRole("button", { name: /^全体チャット/ }).click();
    const message = `${variant}の参加者管理連絡です。`;
    const sentMessage = page.locator("p", { hasText: message });
    if ((await sentMessage.count()) === 0) {
      await page
        .getByRole("textbox", { name: "全体チャットにメッセージを送る" })
        .fill(message);
      await page.getByTitle("送信").click();
    }
    await expect(sentMessage.first()).toBeVisible();
    await page.getByRole("button", { name: /団体ホーム/ }).click();
    await page.getByRole("button", { name: /^イベント/ }).click();

    const cancelButton = managedEvent.getByRole("button", {
      name: "中止",
      exact: true,
    });
    if (await cancelButton.isVisible()) {
      await cancelButton.click();
      const cancellationDialog = page.getByRole("alertdialog", {
        name: "イベントを中止",
      });
      await cancellationDialog
        .getByLabel("中止理由")
        .fill(`${variant}の中止動線確認です。`);
      await cancellationDialog
        .getByRole("button", { name: "イベントを中止する" })
        .click();
      await expect(cancellationDialog).toBeHidden();
      await expect.poll(async () =>
        (await readFirestoreDocument(eventPath)).fields?.status?.stringValue,
      ).toBe("cancelled");
    }
    await expect(managedEvent.getByText("中止", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("admin can load reports beyond the first review page", async ({
    page,
  }, testInfo) => {
    await login(page, adminEmail(testInfo.project.name), "admin123");

    const reportQueue = page.locator(".admin-report-card");
    await expect(reportQueue).toHaveAttribute("aria-busy", "false");
    await expect(reportQueue.getByText("E2E ページング通報 55")).toHaveCount(0);
    await reportQueue.getByRole("button", { name: "さらに50件" }).click();
    await expect(reportQueue.getByText("全件表示")).toBeVisible({timeout: 20_000});
    await expect(reportQueue.getByText("E2E ページング通報 55")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("admin assignments restore saved values and recover from read and save failures", async ({
    page,
  }, testInfo) => {
    const suffix = projectSuffix(testInfo.project.name);
    const eventId = `admin-review-event-${suffix}`;
    const title = `E2E 管理審査イベント ${projectVariant(testInfo.project.name)}`;
    testInfo.setTimeout(75_000);
    // A previous attempt may have completed the assignment before timing out.
    if (testInfo.retry) await deleteFirestoreDocument(`adminAssignments/event_${eventId}`);
    await installEngagementFailures(page);
    await page.addInitScript((targetId) => {
      if (!sessionStorage.getItem("e2e-assignment-read-failed")) {
        sessionStorage.setItem("e2e-assignment-read-failed", "1");
        window.engagementFailure = {
          operation: "loadAdminAssignment",
          mode: "immediate",
          targetId,
          repeat: true,
        };
      }
    }, eventId);
    await login(page, adminEmail(testInfo.project.name), "admin123");
    const control = page
      .locator(".admin-review-item")
      .filter({ hasText: title })
      .locator(".admin-assignment-controls");
    await expect(control.getByRole("alert")).toContainText(
      "検証用のloadAdminAssignment失敗",
    );
    await clearEngagementFailure(page);
    await control.getByRole("button", { name: "担当情報を再読み込み" }).click();
    await expect(control.getByLabel("対応状況")).toBeEnabled();
    await control.getByLabel("対応状況").selectOption("in_progress");
    await control.getByLabel("対応期限").fill("2030-11-01");
    await failEngagementOperation(page, "saveAdminAssignment", "deferred");
    await control
      .getByRole("button", { name: "自分が担当", exact: true })
      .click();
    await expect(
      control.getByRole("button", { name: "保存中…", exact: true }),
    ).toBeDisabled();
    await rejectEngagementOperation(page);
    await expect(control.getByRole("alert")).toContainText(
      "検証用のsaveAdminAssignment失敗",
    );
    await expect(control.getByLabel("対応期限")).toHaveValue("2030-11-01");
    await control
      .getByRole("button", { name: "自分が担当", exact: true })
      .click();
    await expect(control.getByRole("status")).toHaveText(
      "担当情報を保存しました。",
    );
    await expect.poll(async () =>
      (await readFirestoreDocument(`adminAssignments/event_${eventId}`)).fields?.status?.stringValue,
    ).toBe("in_progress");
    await page.reload();
    await expect(control.getByLabel("対応状況")).toBeEnabled({timeout: 25_000});
    await expect(control.getByLabel("対応状況")).toHaveValue("in_progress");
    await expect(control.getByLabel("対応期限")).toHaveValue("2030-11-01");
    await control.getByLabel("対応状況").selectOption("completed");
    await control.getByLabel("対応期限").fill("");
    await control.getByRole("button", { name: "担当内容を保存" }).click();
    await expect(control.getByRole("status")).toHaveText(
      "担当情報を保存しました。",
    );
    await page.reload();
    await expect(control.getByLabel("対応状況")).toBeEnabled({timeout: 25_000});
    await expect(control.getByLabel("対応状況")).toHaveValue("completed");
    await expect(control.getByLabel("対応期限")).toHaveValue("");
    const saved = await readFirestoreDocument(
      `adminAssignments/event_${eventId}`,
    );
    expect(saved.fields?.status?.stringValue).toBe("completed");
    expect(saved.fields?.dueAt).toBeUndefined();
    await expectNoHorizontalOverflow(page);
  });

  test("admin can inspect and complete review operations", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(120_000);
    const variant = projectVariant(testInfo.project.name);
    const suffix = projectSuffix(testInfo.project.name);
    await login(page, adminEmail(testInfo.project.name), "admin123");

    await expect(
      page.getByRole("heading", { name: "イベント審査" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "利用状況" })).toBeVisible();
    await expect(page.getByText("登録ユーザー", { exact: true })).toBeVisible();
    await expect(page.getByText("申込完了率", { exact: true })).toBeVisible();
    await expect(
      page.getByText("直近7日の画面エラー", { exact: true }),
    ).toBeVisible();
    const adminSearch = page.getByLabel("管理対象を検索");
    await adminSearch.fill("E2E");
    await page
      .getByRole("button", { name: "ダッシュボードのホームへ戻る" })
      .click();
    await expect(adminSearch).toHaveValue("");
    const managedUserScrollRegion = page.getByRole("region", {
      name: "ユーザー管理一覧",
    });
    await expect(managedUserScrollRegion).toBeVisible();
    const managedUserScrollState = await managedUserScrollRegion.evaluate(
      (element) => ({
        itemCount: element.children.length,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        overflowY: window.getComputedStyle(element).overflowY,
      }),
    );
    expect(managedUserScrollState.itemCount).toBeGreaterThan(10);
    expect(managedUserScrollState.scrollHeight).toBeGreaterThan(
      managedUserScrollState.clientHeight,
    );
    expect(managedUserScrollState.overflowY).toBe("auto");
    await expect(page.getByText("E2E 審査待ちイベント")).toBeVisible();
    const eventReviewItem = page
      .locator(".admin-review-item")
      .filter({ hasText: "E2E 審査待ちイベント" });
    await eventReviewItem.getByRole("button", { name: "内容を見る" }).click();
    await expect(
      page.getByText("E2Eで確認する学生歓迎の地域イベントです。"),
    ).toBeVisible();
    await expect(page.getByText("地域の人とつながる")).toBeVisible();
    await expect(page.getByText("少人数で話しやすく")).toHaveCount(0);
    await eventReviewItem.getByRole("button", { name: "公開する" }).click();
    await expect(
      page.getByRole("alertdialog", { name: "イベントを公開しますか？" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();

    const dedicatedEventReview = page
      .locator(".admin-review-item")
      .filter({ hasText: `E2E 管理審査イベント ${variant}` });
    const eventPath = `events/admin-review-event-${suffix}`;
    if (!testInfo.retry || (await readFirestoreDocument(eventPath)).fields?.status?.stringValue !== "published") {
      await dedicatedEventReview.getByRole("button", { name: "公開する" }).click();
      const approval = page.waitForResponse(response => {
        const request = response.request();
        return response.url().endsWith("/adminManageResource") &&
          request.method() === "POST" &&
          request.postDataJSON()?.data?.targetId === `admin-review-event-${suffix}`;
      });
      await page
        .getByRole("alertdialog", { name: "イベントを公開しますか？" })
        .getByRole("button", { name: "公開する" })
        .click();
      expect((await approval).ok()).toBe(true);
    }
    expect((await readFirestoreDocument(eventPath)).fields?.status?.stringValue).toBe("published");
    await expect(dedicatedEventReview).toBeHidden();

    await expect(
      page.getByRole("heading", { name: "アカウント審査" }),
    ).toBeVisible();
    await expect(page.getByText("E2E 承認待ち")).toBeVisible();
    await expect(page.getByRole("heading", { name: "通報" })).toBeVisible();
    await expect(page.getByText("E2Eで確認する通報です。")).toBeVisible();

    const accountReviewItem = page
      .locator(".review-row")
      .filter({ hasText: "E2E 承認待ち" });
    await accountReviewItem.getByRole("button", { name: "見送る" }).click();
    await expect(
      page.getByRole("alertdialog", { name: "アカウントを見送る" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();

    const accountReviewSection = page.locator(".role-card").filter({
      has: page.getByRole("heading", { name: "アカウント審査" }),
    });
    const dedicatedAccountReview = accountReviewSection
      .locator(".review-row")
      .filter({ hasText: `E2E 審査対象 ${variant}` });
    const reviewUserStatus = async () =>
      (await readFirestoreDocument(`users/admin-review-user-${suffix}`)).fields?.status?.stringValue;
    // A retry can start after the previous browser has committed the approval.
    if (await reviewUserStatus() !== "active") {
      await dedicatedAccountReview.getByRole("button", { name: "承認する" }).click();
      await page
        .getByRole("alertdialog", { name: "アカウントを承認しますか？" })
        .getByRole("button", { name: "承認する" })
        .click();
    }
    await expect.poll(reviewUserStatus, { timeout: 45_000 }).toBe("active");
    try {
      await expect(dedicatedAccountReview).toBeHidden();
    } catch {
      // A delayed emulator snapshot can leave the completed action in the queue.
      await page.getByRole("button", {name:"審査キューを更新"}).click();
      await expect(dedicatedAccountReview).toBeHidden();
    }
    await page
      .getByRole("button", { name: "さらに50件読み込む", exact: true })
      .first()
      .click();
    await expect(page.getByText("E2E ページング対象 54")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("admin can complete a reported-content review", async ({
    page,
  }, testInfo) => {
    const variant = projectVariant(testInfo.project.name);
    const id = `admin-moderation-report-${projectSuffix(testInfo.project.name)}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
    const description = `E2E モデレーション通報 ${id}`;
    await writeFirestoreDocument(`reports/${id}`, {
      reporterId:{stringValue:"student-e2e"}, targetType:{stringValue:"event"},
      targetId:{stringValue:"event-e2e-published"}, targetTitle:{stringValue:"E2E 地域交流会"},
      reason:{stringValue:"その他"}, description:{stringValue:description},
      status:{stringValue:"submitted"}, createdAt:{timestampValue:new Date().toISOString()},
    });
    await login(page, adminEmail(testInfo.project.name), "admin123");

    const report = page.locator(".review-row")
      .filter({has:page.getByText(description,{exact:true})});
    await expect(report).toBeVisible();
    await report.getByRole("button", { name: "対応済み", exact: true }).click();
    const dialog = page.getByRole("alertdialog", {
      name: "通報を対応済みにする",
    });
    await dialog
      .getByLabel("対応内容・記録")
      .fill(`${variant}で内容を確認しました。`);
    await dialog.getByRole("button", { name: "対応済みにする" }).click();
    await expect(page.getByText("通報を対応済みにしました。")).toBeVisible();
    await expect(report).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });

  test("admin can delete reported and directly managed events", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(120_000);
    page.setDefaultTimeout(20_000);
    const variant = projectVariant(testInfo.project.name);
    const suffix = projectSuffix(testInfo.project.name);
    const attempt = testInfo.retry || testInfo.repeatEachIndex
      ? `${suffix}-attempt-${testInfo.repeatEachIndex}-${testInfo.retry}`
      : suffix;
    const reportedEventId = `admin-reported-event-${attempt}`;
    const directEventId = `admin-direct-event-${attempt}`;
    const reportId = `admin-delete-report-${attempt}`;
    const updatedAt = {timestampValue: new Date().toISOString()};
    const {fields} = await readFirestoreDocument(`events/event-e2e-open-${suffix}`);
    const reportTitle = `E2E 管理通報イベント ${attempt}`;
    const directTitle = `E2E 直接削除イベント ${attempt}`;
    const reportDescription = `E2E管理削除通報 ${attempt}`;
    for (const [id, title] of [[reportedEventId, reportTitle], [directEventId, directTitle]]) {
      await writeFirestoreDocument(`events/${id}`, {
        ...fields, title:{stringValue:title}, applicantCount:{integerValue:"0"},
        createdBy:{stringValue:"org-e2e"}, organizationId:{stringValue:"org-e2e"},
        createdAt:updatedAt, updatedAt,
      });
    }
    await writeFirestoreDocument(`reports/${reportId}`, {
      reporterId:{stringValue:"student-e2e"}, targetType:{stringValue:"event"},
      targetId:{stringValue:reportedEventId}, targetTitle:{stringValue:reportTitle},
      reason:{stringValue:"不適切な内容"}, description:{stringValue:reportDescription},
      status:{stringValue:"submitted"}, createdAt:updatedAt,
    });
    const deletionReason = `E2E ${variant}で管理者の削除権限と関連データを確認しました。`;
    await login(page, adminEmail(testInfo.project.name), "admin123");

    const reportedEvent = page
      .locator(".review-row")
      .filter({ has: page.getByText(reportDescription, {exact:true}) });
    await reportedEvent
      .getByRole("button", { name: "対象を削除", exact: true })
      .click();
    const reportDeleteDialog = page.getByRole("alertdialog", {
      name: "通報対象イベントを削除",
    });
    await reportDeleteDialog
      .getByLabel("削除理由・対応記録")
      .fill(deletionReason);
    await reportDeleteDialog
      .getByRole("button", { name: "イベントを削除する" })
      .click();
    await expect.poll(
      () => firestoreDocumentExists(`events/${reportedEventId}`),
      {timeout: 15_000},
    ).toBe(false);
    await expect(reportedEvent).toBeHidden();
    await expect.poll(async () =>
      (await readFirestoreDocument(`reports/${reportId}`)).fields?.status?.stringValue,
    ).toBe("resolved");

    const eventManagementSection = page.locator(".role-card").filter({
      has: page.getByRole("heading", { name: "公開中のイベント" }),
    });
    const directEvent = eventManagementSection
      .locator(".review-row")
      .filter({ has: page.getByText(directTitle, {exact:true}) });
    await expect(directEvent).toBeVisible();
    await directEvent
      .getByRole("button", { name: "削除", exact: true })
      .click();
    const directEventDialog = page.getByRole("alertdialog", {
      name: "イベントを完全に削除",
    });
    await directEventDialog
      .getByLabel("削除理由・対応記録")
      .fill(deletionReason);
    await directEventDialog
      .getByRole("button", { name: "イベントを削除する" })
      .click();
    await expect.poll(
      () => firestoreDocumentExists(`events/${directEventId}`),
      {timeout: 15_000},
    ).toBe(false);
    await expect(directEvent).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });

  test("admin can complete a requested user deletion", async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(120_000);
    const variant = projectVariant(testInfo.project.name);
    const suffix = projectSuffix(testInfo.project.name);
    const deletionReason = `E2E ${variant}で管理者の削除権限と関連データを確認しました。`;
    await login(page, adminEmail(testInfo.project.name), "admin123");

    const deletionQueue = page.locator(".admin-deletion-card");
    await expect(
      deletionQueue.getByRole("heading", {
        name: "退会・データ削除",
      }),
    ).toBeVisible();
    const deletionRequest = deletionQueue
      .locator(".review-row")
      .filter({ hasText: `E2E 削除対象 ${variant}` });
    await expect(deletionRequest).toContainText(
      `E2E ${variant}の退会・データ削除申請です。`,
    );

    const userReport = page
      .locator(".review-row")
      .filter({ hasText: `削除ユーザー通報の匿名化確認 ${variant}` });
    const reportStatus = async () =>
      (await readFirestoreDocument(`reports/admin-user-report-${suffix}`)).fields?.status?.stringValue;
    if (await reportStatus() !== "resolved") {
      await userReport.getByRole("button", { name: "対応済み", exact: true }).click();
      const userReportDialog = page.getByRole("alertdialog", {
        name: "通報を対応済みにする",
      });
      await userReportDialog
        .getByLabel("対応内容・記録")
        .fill(`${variant}で削除前の内容を確認しました。`);
      await userReportDialog.getByRole("button", { name: "対応済みにする" }).click();
    }
    await expect.poll(reportStatus, { timeout: 30_000 }).toBe("resolved");
    await expect(userReport).toBeHidden();

    const userOperations = page.locator(".role-card").filter({
      has: page.getByRole("heading", { name: "ユーザー管理" }),
    });
    const managedUser = userOperations
      .locator(".review-row")
      .filter({ hasText: `E2E 削除対象 ${variant}` });
    const loadMoreUsers = userOperations.getByRole("button", {
      name: "さらに50件読み込む",
    });
    const userList = userOperations.locator(".admin-scroll-list");
    const userStatus = async () =>
      (await readFirestoreDocument(`users/admin-delete-user-${suffix}`)).fields?.status?.stringValue;
    const alreadySuspended = (await userStatus()) === "suspended";
    if (alreadySuspended) {
      await userOperations.getByRole("button", {name:"停止中", exact:true}).click();
    }
    // The visible row count can stay unchanged on a page of other statuses.
    for (;;) {
      await expect(userList).toHaveAttribute("aria-busy", "false");
      await expect(userOperations.getByRole("alert")).toHaveCount(0);
      if (await managedUser.count() || !(await loadMoreUsers.isVisible())) break;
      await loadMoreUsers.click();
    }
    await expect(managedUser).toBeVisible();
    if (!alreadySuspended) {
      await managedUser.getByRole("button", { name: "停止", exact: true }).click();
      const suspendDialog = page.getByRole("alertdialog", {
        name: "アカウントを停止",
      });
      await suspendDialog.getByLabel("停止理由").fill(deletionReason);
      await suspendDialog.getByRole("button", { name: "利用を停止する" }).click();
    }
    await expect.poll(userStatus, { timeout: 30_000 }).toBe("suspended");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await page.getByRole("button", { name: "停止中", exact: true }).click();

    const suspendedUser = userOperations
      .locator(".review-row")
      .filter({ hasText: `E2E 削除対象 ${variant}` });
    await expect(suspendedUser).toBeVisible();
    await deletionRequest
      .getByRole("button", { name: "削除を実行", exact: true })
      .click();
    const userDeleteDialog = page.getByRole("alertdialog", {
      name: "退会申請を承認して削除",
    });
    const reason = userDeleteDialog.getByLabel("本人確認・対応記録");
    await expect(async () => {
      await reason.fill(deletionReason);
      await expect(userDeleteDialog.getByRole("button", {
        name: "アカウントを完全に削除",
      })).toBeEnabled({ timeout: 1500 });
    }).toPass({ timeout: 10_000 });
    await userDeleteDialog.getByRole("button", { name: "アカウントを完全に削除" }).click();
    await expect.poll(
      () => firestoreDocumentExists(`users/admin-delete-user-${suffix}`),
      {timeout: 45_000},
    ).toBe(false);
    await expect(suspendedUser).toBeHidden();
    await expect(deletionRequest).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });
});
