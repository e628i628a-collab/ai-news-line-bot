// 本番配信元ごとの利用許可設定
const LIVE_NEWS_PERMISSIONS = {

  mynavi: {
    allowed: true,
    hosts: ["news.mynavi.jp"]
  },

  allabout: {
    allowed: true,
    hosts: ["news.allabout.co.jp"]
  },

  eff: {
    allowed: true,
    hosts: ["www.eff.org", "eff.org"]
  },

  globalvoices: {
    allowed: true,
    hosts: ["globalvoices.org", "www.globalvoices.org"]
  },

  x: {
    allowed: false,
    hosts: ["x.com", "twitter.com"]
  }

};


// 配信元の利用許可確認
function isLiveSourceAllowed(sourceId) {

  if (
    typeof sourceId !== "string" ||
    !Object.prototype.hasOwnProperty.call(
      LIVE_NEWS_PERMISSIONS, sourceId
    )
  ) {
    return false;
  }

  return LIVE_NEWS_PERMISSIONS[sourceId].allowed === true;
}


// 本番記事URLの確認
function isAllowedLiveNewsUrl(sourceId, url) {

  if (!isLiveSourceAllowed(sourceId)) {
    return false;
  }

  if (
    typeof url !== "string" ||
    url.length > 2048 ||
    /[\s\\\x00-\x1f\x7f]/.test(url)
  ) {
    return false;
  }

  const match = url.match(
    /^https:\/\/([a-zA-Z0-9.-]+)\/[^#]+$/
  );

  if (!match) {
    return false;
  }

  const host = match[1].toLowerCase();

  return LIVE_NEWS_PERMISSIONS[
    sourceId
  ].hosts.includes(host);
}


// 本番記事の配信許可確認
function validateLiveNewsArticle(article) {

  return Boolean(
    article &&
    typeof article.title === "string" &&
    article.title.trim().length > 0 &&
    article.title.length <= 1000 &&
    isAllowedLiveNewsUrl(
      article.source_id,
      article.url
    )
  );
}


// 単体テスト（LINE送信なし）
function testLiveNewsPermission() {

  const cases = [

    ["マイナビ許可",
      isAllowedLiveNewsUrl(
        "mynavi",
        "https://news.mynavi.jp/article/sample/"
      ), true],

    ["All About許可",
      isAllowedLiveNewsUrl(
        "allabout",
        "https://news.allabout.co.jp/articles/sample/"
      ), true],

    ["EFF許可",
      isAllowedLiveNewsUrl(
        "eff",
        "https://www.eff.org/deeplinks/sample"
      ), true],

    ["Global Voices許可",
      isAllowedLiveNewsUrl(
        "globalvoices",
        "https://globalvoices.org/sample/"
      ), true],

    ["X配信禁止",
      isAllowedLiveNewsUrl(
        "x",
        "https://x.com/sample/status/123"
      ), false],

    ["未登録配信元拒否",
      isLiveSourceAllowed("unknown"), false],

    ["異なる配信元拒否",
      isAllowedLiveNewsUrl(
        "mynavi",
        "https://www.eff.org/sample"
      ), false],

    ["偽装ドメイン拒否",
      isAllowedLiveNewsUrl(
        "mynavi",
        "https://news.mynavi.jp.example.com/sample"
      ), false],

    ["HTTP拒否",
      isAllowedLiveNewsUrl(
        "mynavi",
        "http://news.mynavi.jp/sample"
      ), false],

    ["架空ニュース拒否",
      isAllowedLiveNewsUrl(
        "mynavi",
        "https://example.invalid/test/sample"
      ), false],

    ["正常記事許可",
      validateLiveNewsArticle({
        title: "確認用ニュース",
        source_id: "mynavi",
        url: "https://news.mynavi.jp/article/sample/"
      }), true],

    ["空タイトル拒否",
      validateLiveNewsArticle({
        title: "",
        source_id: "mynavi",
        url: "https://news.mynavi.jp/article/sample/"
      }), false]

  ];

  let passed = 0;

  cases.forEach(function(item) {

    const [name, actual, expected] = item;

    if (actual === expected) {
      passed++;
      console.log("成功：" + name);
    } else {
      console.log("失敗：" + name);
    }

  });

  console.log("====================");
  console.log("成功件数：" + passed);
  console.log("失敗件数：" + (cases.length - passed));
  console.log("合計：" + passed + " / " + cases.length);
  console.log("====================");

  if (passed !== cases.length) {
    throw new Error("配信許可判定テスト失敗");
  }
}
