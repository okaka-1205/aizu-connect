import { useSyncExternalStore } from "react";

const standalone = "(display-mode: standalone)";

function subscribe(onChange: () => void) {
  const mode = window.matchMedia(standalone);
  mode.addEventListener("change", onChange);
  return () => mode.removeEventListener("change", onChange);
}

function isStandalone() {
  return window.matchMedia(standalone).matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function HomeScreenGuide() {
  const added = useSyncExternalStore(subscribe, isStandalone);
  const userAgent = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(userAgent);
  const inLine = /\bLine\//i.test(userAgent);
  const iosSafari = ios && /Version\/.*Safari\//i.test(userAgent);
  const androidChrome = android && /Chrome\//i.test(userAgent) &&
    !/; wv\)|SamsungBrowser|EdgA|OPR/i.test(userAgent);
  const isSharedLink = Boolean(window.location.search || window.location.hash);

  return (
    <details className="home-screen-guide">
      <summary>ホーム画面に追加する方法</summary>
      {added ? (
        <p>ホーム画面のアイコンから起動しています。次回も同じアイコンから開けます。</p>
      ) : inLine ? (
        <p>LINEのメニューから外部ブラウザーで開いてください。iPhoneはSafari、AndroidはChromeでAizu Connectを開くと、追加手順を確認できます。</p>
      ) : iosSafari || androidChrome ? (
        <>
          {isSharedLink && <p>募集・受付リンクを開いている場合は、先に<a href="/" target="_blank" rel="noreferrer">トップページを別タブで開く</a>と、次回トップページから始められます。</p>}
          {iosSafari ? (
            <p>Safariの共有メニューで「ホーム画面に追加」を選び、「追加」をタップします。「ウェブアプリとして開く」が表示される場合はオンにします。</p>
          ) : (
            <p>Chromeのその他メニューで「ホーム画面に追加」または「インストールしてショートカットを作成」を選び、画面の案内に沿って追加します。</p>
          )}
          <p>すでにアイコンがある場合は、そのアイコンから開けます。</p>
        </>
      ) : ios || android ? (
        <p>追加の項目が見つからない場合は、{ios ? "Safari" : "Chrome"}で開き直してください。このままブラウザーで利用することもできます。</p>
      ) : (
        <p>この端末では、ブラウザーのお気に入りから開けます。スマートフォンで開くと、対応した追加方法を確認できます。</p>
      )}
    </details>
  );
}
