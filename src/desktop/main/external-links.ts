const ALLOWED = [{ host: "github.com", paths: ["/settings/personal-access-tokens/", "/settings/tokens/"] }];

/**
 * 画面のリンクのうち、既定のブラウザで開いてよいもの（アカウントを足すときの「GitHub でトークンを作る」だけ）。
 * どれでも開けるようにしない理由: renderer に載るものが何を開けるかを、アプリが用意したリンクに絞りたいため
 */
export const isAllowedExternalUrl = (url: string) => {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && ALLOWED.some((allowed) => parsed.hostname === allowed.host && allowed.paths.some((path) => parsed.pathname.startsWith(path)));
};
