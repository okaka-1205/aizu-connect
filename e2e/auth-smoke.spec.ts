import { expect, test } from "@playwright/test";

test.describe("auth entry", () => {
  test("shows the registration entry point and switches to login", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(
      page.getByRole("heading", { name: "アカウントを作成" }),
    ).toBeVisible();
    await expect(page.getByLabel("メールアドレス")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "アカウントを作成" }),
    ).toBeVisible();
    const grade = page.getByLabel("学年", {exact:true});
    await grade.clear();
    await expect(grade).toHaveValue("");
    await grade.press("2");
    await expect(grade).toHaveValue("2");
    await expect(page.getByLabel("学科（任意）")).not.toHaveAttribute("required","");
    await expect(page.getByLabel("興味分野（任意）")).not.toHaveAttribute("required","");
    const legalConsent = page.getByRole("checkbox", {
      name: "利用規約とプライバシーポリシーに同意します",
    });
    await expect(legalConsent).toBeVisible();
    await expect(legalConsent).toHaveAttribute("required", "");
    const eligibilityConsent = page.getByRole("checkbox", {
      name: /18歳以上です。または16歳・17歳/,
    });
    await expect(eligibilityConsent).toBeVisible();
    await expect(eligibilityConsent).toHaveAttribute("required", "");
    await expect(page.getByLabel("メールアドレス")).toHaveAttribute(
      "required",
      "",
    );
    await expect(page.getByPlaceholder("10文字以上")).toHaveAttribute(
      "minlength",
      "10",
    );
    const accountType = page.getByRole("group", {
      name: "アカウント種別",
    });
    await expect(
      accountType.getByRole("button", { name: "個人" }),
    ).toHaveAttribute("aria-pressed", "true");
    await accountType.getByRole("button", { name: "団体・自治体" }).click();
    await expect(page.getByLabel("団体・自治体名")).toBeVisible();
    await expect(page.getByLabel("表示名")).toBeHidden();
    await accountType.getByRole("button", { name: "個人" }).click();
    await expect(page.getByLabel("表示名")).toBeVisible();

    await page.getByRole("button", { name: "ログイン" }).click();

    await expect(page.getByRole("heading", { name: "ログイン" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "ログインする" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "パスワードを忘れた方" }),
    ).toBeVisible();
    await expect(
      page.getByRole("group", { name: "アカウント種別" }),
    ).toBeHidden();
    await expect(legalConsent).toBeHidden();
  });

  test("opens legal documents from the auth screen", async ({ page }) => {
    await page.goto("/");

    await page.getByRole("button", { name: "利用規約" }).click();
    const termsDialog = page.getByRole("dialog", { name: "利用規約" });
    const termsBody = page.getByRole("region", { name: "利用規約の本文" });
    await expect(termsDialog).toBeVisible();
    await expect(termsBody).toBeFocused();
    await expect(
      page.getByRole("heading", { name: "第1条 適用とアカウント" }),
    ).toBeVisible();
    await expect(page.getByText("2026年10月19日")).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: "オープンソースソフトウェアのライセンス表示",
      }),
    ).toHaveAttribute("href", "/open-source-notices.txt");
    await termsBody.press("PageDown");
    await expect
      .poll(() => termsBody.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    const legalLayout = await termsDialog.evaluate((dialog) => {
      const body = dialog.querySelector<HTMLElement>(".legal-dialog-body");
      const dialogBounds = dialog.getBoundingClientRect();
      const bodyBounds = body?.getBoundingClientRect();
      return {
        bodyBottom: Math.round(bodyBounds?.bottom ?? 0),
        dialogBottom: Math.round(dialogBounds.bottom),
      };
    });
    expect(legalLayout.bodyBottom).toBeLessThanOrEqual(
      legalLayout.dialogBottom,
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "利用規約" })).toBeHidden();

    await page.getByRole("button", { name: "プライバシーポリシー" }).click();
    await expect(
      page.getByRole("dialog", { name: "プライバシーポリシー" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "1. 取得する情報" }),
    ).toBeVisible();
  });

  test("legal documents can be closed and reopened while the body loads", async ({
    page,
  }) => {
    let releaseBody: () => void = () => {};
    const bodyReady = new Promise<void>((resolve) => {
      releaseBody = resolve;
    });
    await page.route(
      /\/src\/components\/LegalDocumentBody\.tsx(?:\?.*)?$/,
      async (route) => {
        await bodyReady;
        await route.continue();
      },
    );

    try {
      await page.goto("/");
      const termsButton = page.getByRole("button", { name: "利用規約" });
      await termsButton.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "利用規約" });
      await expect(dialog.getByRole("status")).toHaveText(
        "本文を読み込んでいます。",
      );
      await expect(
        dialog.getByRole("region", { name: "利用規約の本文" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        dialog.getByRole("button", { name: "閉じる" }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(termsButton).toBeFocused();

      releaseBody();
      const privacyButton = page.getByRole("button", {
        name: "プライバシーポリシー",
      });
      await privacyButton.focus();
      await page.keyboard.press("Enter");
      const privacyDialog = page.getByRole("dialog", {
        name: "プライバシーポリシー",
      });
      await expect(
        privacyDialog.getByRole("heading", { name: "1. 取得する情報" }),
      ).toBeVisible();
      await expect(
        privacyDialog.getByRole("region", {
          name: "プライバシーポリシーの本文",
        }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(privacyButton).toBeFocused();
    } finally {
      releaseBody();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
});

const iphoneSafari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const androidChrome = "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36";

for (const [device, agent, instructions] of [
  ["iPhone Safari", iphoneSafari, /Safariの共有メニュー/],
  ["Android Chrome", androidChrome, /Chromeのその他メニュー/],
  ["LINE", iphoneSafari + " Line/15.12.0", /LINEのメニューから外部ブラウザー/],
  ["desktop", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/604.1", /ブラウザーのお気に入り/],
] as const) {
  test(`#225 shows the ${device} guide without losing the recruitment link`, async ({page}) => {
    await page.addInitScript(userAgent => {
      Object.defineProperty(navigator, "userAgent", {get: () => userAgent});
      Object.defineProperty(navigator, "maxTouchPoints", {get: () => 0});
    }, agent);
    await page.setViewportSize({width: 390, height: 740});
    await page.goto("/?join=recruitment-test");
    const guide = page.getByText("ホーム画面に追加する方法", {exact:true});
    await expect(guide).toBeVisible();
    await guide.click();
    await expect(page.getByText(instructions)).toBeVisible();
    if (device === "iPhone Safari" || device === "Android Chrome") {
      await expect(page.getByRole("link", {name: "トップページを別タブで開く"})).toHaveAttribute("href", "/");
    }
    await guide.click();
    await expect(page.getByText(instructions)).toBeHidden();
    await page.getByRole("button", {name: "ログイン", exact:true}).click();
    await expect(page.getByText(/ログイン後に募集内容を確認し/)).toBeVisible();
    await expect(page).toHaveURL(/\?join=recruitment-test$/);
  });
}

test("#225 recognizes iPhone launched from its home-screen icon", async ({page}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", {get: () => true}));
  await page.goto("/");
  await page.getByText("ホーム画面に追加する方法", {exact:true}).click();
  await expect(page.getByText(/ホーム画面のアイコンから起動しています/)).toBeVisible();
});
