
// ========================================
// News Collector
// クラウド本番RSSニュース取得
// ========================================

// Python側のRSS取得先・カテゴリーと共通
// 本番X取得は対象外
const LIVE_RSS_SOURCES = {
  "mynavi": {
    "name": "マイナビニュース",
    "language": "ja",
    "categories": {
      "総合": "https://news.mynavi.jp/rss/index",
      "エンタメ": "https://news.mynavi.jp/rss/entertainment/entertainment",
      "スポーツ": "https://news.mynavi.jp/rss/entertainment/entertainment/sports",
      "経済": "https://news.mynavi.jp/rss/kurashi/life/investment",
      "ネット": "https://news.mynavi.jp/rss/digital/pc/internet",
      "IT": "https://news.mynavi.jp/rss/techplus/enterprise",
      "テクノロジー": "https://news.mynavi.jp/rss/techplus/technology",
      "科学": "https://news.mynavi.jp/rss/techplus/technology/science",
      "美容": "https://news.mynavi.jp/rss/kurashi/life/beauty",
      "暮らし": "https://news.mynavi.jp/rss/kurashi/life/residence",
      "健康": "https://news.mynavi.jp/rss/kurashi/life/health",
      "グルメ": "https://news.mynavi.jp/rss/kurashi/life/gourmet",
      "お出かけ": "https://news.mynavi.jp/rss/kurashi/life/leisure",
      "カルチャー": "https://news.mynavi.jp/rss/entertainment/entertainment/book",
      "アニメ": "https://news.mynavi.jp/rss/entertainment/hobby/animation",
      "ゲーム": "https://news.mynavi.jp/rss/entertainment/hobby/game",
      "地域": "https://news.mynavi.jp/rss/kurashi/local_ict",
      "就職・仕事": "https://news.mynavi.jp/rss/kurashi/jobhunting",
      "家電": "https://news.mynavi.jp/rss/digital/kaden"
    }
  },
  "allabout": {
    "name": "All About",
    "language": "ja",
    "categories": {
      "総合": "https://news.allabout.co.jp/rss/all_latest/"
    }
  },
  "eff": {
    "name": "EFF",
    "language": "en",
    "categories": {
      "IT": "https://www.eff.org/rss/updates.xml"
    }
  },
  "globalvoices": {
    "name": "Global Voices",
    "language": "en",
    "categories": {
      "海外": "https://globalvoices.org/feed/"
    }
  }
};

// 対応するRSS設定を確認
function getLiveRssSettings(settings) {

  if (!validateScheduleSettings(settings)) {
    throw new Error("RSSニュース取得設定が正しくありません");
  }

  if (
    !isLiveSourceAllowed(settings.source) ||
    !Object.prototype.hasOwnProperty.call(
      LIVE_RSS_SOURCES, settings.source
    )
  ) {
    throw new Error("本番RSS取得が許可されていない配信元です");
  }

  const source = LIVE_RSS_SOURCES[settings.source];

  const category = settings.category === "すべて"
    ? Object.keys(source.categories)[0]
    : settings.category;

  if (!Object.prototype.hasOwnProperty.call(
    source.categories, category
  )) {
    throw new Error("未対応のRSSカテゴリーです");
  }

  return {
    sourceId: settings.source,
    category: category,
    url: source.categories[category],
    name: source.name,
    language: source.language
  };
}


// XMLの名前空間に依存しない要素取得
function getLiveRssChildren(element, name) {

  return element.getChildren().filter(
    child => child.getName() === name
  );
}


function getLiveRssChildText(element, name) {

  const children = getLiveRssChildren(element, name);

  return children.length
    ? children[0].getText().trim()
    : "";
}


// RSS 2.0・RDF・Atomの記事を探す
function findLiveRssElements(element, name, result) {

  element.getChildren().forEach(child => {

    if (child.getName() === name) {
      result.push(child);
    } else {
      findLiveRssElements(child, name, result);
    }
  });

  return result;
}


// RSSのlink本文とAtomのhref両方に対応
function getLiveRssArticleUrl(item) {

  const links = getLiveRssChildren(item, "link");

  if (links.length) {

    const text = links[0].getText().trim();

    if (text) {
      return text;
    }
  }

  for (const link of links) {

    const rel = link.getAttribute("rel");
    const href = link.getAttribute("href");

    if (
      href &&
      (!rel || rel.getValue() === "alternate")
    ) {
      return href.getValue().trim();
    }
  }

  return "";
}


// タイムゾーン付きの公開日時だけを受け付ける
function parseLiveRssDate(value) {

  if (!value) {
    return null;
  }

  const text = String(value).trim()
    .replace(/\s+\([^)]*\)$/, "");

  if (
    !/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC|UT|[ECMP][SD]T)$/i
      .test(text)
  ) {
    return null;
  }

  const timestamp = Date.parse(text);

  return Number.isFinite(timestamp)
    ? new Date(timestamp)
    : null;
}


// RSSデータを解析する（外部通信なし）
function parseLiveRssNews(xml, settings) {

  const config = getLiveRssSettings(settings);

  if (
    typeof xml !== "string" ||
    !xml.trim() ||
    xml.length > 5000000 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml)
  ) {
    throw new Error("RSSデータが正しくありません");
  }

  let root;

  try {
    root = XmlService.parse(xml).getRootElement();
  } catch (error) {
    throw new Error("RSSのXML解析に失敗しました");
  }

  if (!["rss", "rdf", "feed"].includes(
    root.getName().toLowerCase()
  )) {
    throw new Error("RSSまたはAtom形式ではありません");
  }

  let items = findLiveRssElements(root, "item", []);

  if (!items.length) {
    items = findLiveRssElements(root, "entry", []);
  }

  const keyword = settings.keyword.trim().toLowerCase();
  const seen = new Set();
  const results = [];

  for (const item of items) {

    const title = getLiveRssChildText(item, "title");
    const url = getLiveRssArticleUrl(item);

    const published =
      getLiveRssChildText(item, "pubDate") ||
      getLiveRssChildText(item, "date") ||
      getLiveRssChildText(item, "published") ||
      getLiveRssChildText(item, "updated");

    const date = parseLiveRssDate(published);

    if (
      !title ||
      !/^https?:\/\//i.test(url) ||
      !date
    ) {
      continue;
    }

    if (keyword && !title.toLowerCase().includes(keyword)) {
      continue;
    }

    if (seen.has(url)) {
      continue;
    }

    seen.add(url);

    results.push({
      title: title,
      url: url,
      published_at: Utilities.formatDate(
        date, "Asia/Tokyo", "yyyy/MM/dd HH:mm"
      ),
      published_timestamp: date.getTime(),
      source: config.name,
      source_id: config.sourceId,
      category: config.category,
      language: config.language,
      delivery_allowed: isAllowedLiveNewsUrl(
        config.sourceId, url
      )
    });
  }

  results.sort(
    (a, b) => b.published_timestamp - a.published_timestamp
  );

  return results.slice(0, settings.count);
}


// 取得した記事の配信許可確認・翻訳
// 許可条件を満たさない記事が1件でもあればバッチ全体を停止
function prepareLiveRssNews(xml, settings, translator) {

  const articles = parseLiveRssNews(xml, settings);

  if (!articles.every(article =>
    article.delivery_allowed === true &&
    validateLiveNewsArticle(article)
  )) {
    throw new Error(
      "配信許可条件に一致しないRSS記事があります"
    );
  }

  return articles.map(article => {

    const title = translator(
      article.title,
      settings.translate,
      article.language
    );

    const result = {
      ...article,
      title: title === article.title
        ? title
        : title + "※翻訳"
    };

    if (
      typeof title !== "string" ||
      !validateLiveNewsArticle(result)
    ) {
      throw new Error("翻訳後の記事タイトルが正しくありません");
    }

    return result;
  });
}


// 本番RSSを取得する（LINE送信なし）
function collectLiveRssNews(settings) {

  const config = getLiveRssSettings(settings);

  const response = UrlFetchApp.fetch(
    config.url,
    {
      method: "get",
      headers: {"User-Agent": "Mozilla/5.0"},
      muteHttpExceptions: true,
      followRedirects: true,
      validateHttpsCertificates: true
    }
  );

  if (response.getResponseCode() !== 200) {
    throw new Error(
      "RSS取得に失敗しました。HTTP " +
      response.getResponseCode()
    );
  }

  return prepareLiveRssNews(
    response.getContentText(),
    settings,
    translateTitle
  );
}


// 単体テスト：外部サイトへの接続・LINE送信・保存データ変更なし
function testLiveRssCollector() {

  const settings = {
    ...getDefaultScheduleSettings(),
    source: "mynavi",
    category: "総合",
    keyword: "",
    count: 3,
    translate: false,
    auto: false
  };

  const rss =
    "<rss><channel>" +
    "<item><title>AI News A</title>" +
    "<link>https://news.mynavi.jp/article/a/</link>" +
    "<pubDate>Fri, 18 Dec 2026 00:00:00 GMT</pubDate></item>" +
    "<item><title>AI News B</title>" +
    "<link>https://news.mynavi.jp/article/b/</link>" +
    "<pubDate>Fri, 18 Dec 2026 01:00:00 GMT</pubDate></item>" +
    "<item><title>Other News</title>" +
    "<link>https://news.mynavi.jp/article/c/</link>" +
    "<pubDate>Fri, 18 Dec 2026 02:00:00 GMT</pubDate></item>" +
    "<item><title>Duplicate AI News B</title>" +
    "<link>https://news.mynavi.jp/article/b/</link>" +
    "<pubDate>Fri, 18 Dec 2026 01:00:00 GMT</pubDate></item>" +
    "<item><title>No date</title>" +
    "<link>https://news.mynavi.jp/article/d/</link></item>" +
    "</channel></rss>";

  const atom =
    '<feed xmlns="http://www.w3.org/2005/Atom">' +
    "<entry><title>Sample &amp; Technology</title>" +
    '<link rel="self" href="https://www.eff.org/feed"/>' +
    '<link rel="alternate" href="https://www.eff.org/deeplinks/test"/>' +
    "<updated>2026-12-18T02:00:00Z</updated></entry></feed>";

  const rdf =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"' +
    ' xmlns="http://purl.org/rss/1.0/"' +
    ' xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    "<item><title>RDF Sample</title>" +
    "<link>https://globalvoices.org/test/</link>" +
    "<dc:date>2026-12-18T03:00:00+00:00</dc:date></item></rdf:RDF>";

  const effSettings = {
    ...settings, source: "eff", category: "IT"
  };

  const gvSettings = {
    ...settings, source: "globalvoices", category: "海外"
  };

  function assert(value) {
    if (!value) {
      throw new Error("期待結果と一致しません");
    }
  }

  function rejects(work) {
    try {
      work();
    } catch (error) {
      return true;
    }
    return false;
  }

  const tests = [

    ["マイナビRSS・カテゴリー設定", () => {
      assert(getLiveRssSettings(settings).url ===
             "https://news.mynavi.jp/rss/index");
      assert(Object.keys(LIVE_RSS_SOURCES.mynavi.categories).length === 19);
    }],

    ["すべて・All About設定", () => {
      const result = getLiveRssSettings({
        ...settings, source: "allabout", category: "すべて"
      });
      assert(result.category === "総合");
      assert(result.url === "https://news.allabout.co.jp/rss/all_latest/");
    }],

    ["EFF・Global Voices設定", () => {
      assert(getLiveRssSettings(effSettings).url ===
             "https://www.eff.org/rss/updates.xml");
      assert(getLiveRssSettings(gvSettings).url ===
             "https://globalvoices.org/feed/");
    }],

    ["X本番RSS取得拒否", () => {
      assert(rejects(() => getLiveRssSettings({
        ...settings, source: "x"
      })));
    }],

    ["未対応カテゴリー拒否", () => {
      assert(rejects(() => getLiveRssSettings({
        ...effSettings, category: "美容"
      })));
    }],

    ["RSS解析・新着順・日本時間", () => {
      const articles = parseLiveRssNews(rss, settings);
      assert(articles.length === 3);
      assert(articles[0].title === "Other News");
      assert(articles[0].published_at === "2026/12/18 11:00");
      assert(articles[2].title === "AI News A");
      assert(articles.every(a => a.source_id === "mynavi" &&
        a.delivery_allowed === true));
    }],

    ["大文字・小文字を区別しないキーワード", () => {
      const articles = parseLiveRssNews(rss, {
        ...settings, keyword: "ai"
      });
      assert(articles.length === 2);
      assert(articles[0].title === "AI News B");
    }],

    ["取得件数上限", () => {
      assert(parseLiveRssNews(rss, {
        ...settings, count: 1
      }).length === 1);
    }],

    ["重複URLと公開日時なしを除外", () => {
      const articles = parseLiveRssNews(rss, {
        ...settings, count: 10
      });
      assert(articles.length === 3);
      assert(new Set(articles.map(a => a.url)).size === 3);
    }],

    ["Atomのalternateリンク・名前空間", () => {
      const articles = parseLiveRssNews(atom, effSettings);
      assert(articles.length === 1);
      assert(articles[0].url === "https://www.eff.org/deeplinks/test");
      assert(articles[0].title === "Sample & Technology");
      assert(articles[0].language === "en");
    }],

    ["RDF・名前空間付き公開日", () => {
      const articles = parseLiveRssNews(rdf, gvSettings);
      assert(articles.length === 1);
      assert(articles[0].published_at === "2026/12/18 12:00");
    }],

    ["未許可URLを含むバッチを拒否", () => {
      const invalid = rss.replace(
        "https://news.mynavi.jp/article/c/",
        "https://example.invalid/test/c"
      );
      assert(rejects(() => prepareLiveRssNews(
        invalid, settings, title => title
      )));
    }],

    ["翻訳と配信元情報を維持", () => {
      const articles = prepareLiveRssNews(atom, {
        ...effSettings, translate: true
      }, (title, enabled, language) => {
        assert(enabled && language === "en");
        return "翻訳記事";
      });
      assert(articles[0].title === "翻訳記事※翻訳");
      assert(articles[0].source_id === "eff");
      assert(articles[0].delivery_allowed === true);
    }],

    ["不正な翻訳結果を拒否", () => {
      assert(rejects(() => prepareLiveRssNews(
        atom, effSettings, () => undefined
      )));
    }],

    ["対象記事なし", () => {
      const articles = prepareLiveRssNews(rss, {
        ...settings, keyword: "NO_MATCH_987654321"
      }, title => title);
      assert(articles.length === 0);
    }],

    ["不正なXML・DOCTYPEを拒否", () => {
      assert(rejects(() => parseLiveRssNews("<rss>", settings)));
      assert(rejects(() => parseLiveRssNews(
        "<!DOCTYPE rss><rss/>", settings
      )));
    }],

    ["タイムゾーンなし・不正日付を拒否", () => {
      assert(parseLiveRssDate("2026-12-18T12:00:00") === null);
      assert(parseLiveRssDate("invalid GMT") === null);
    }]

  ];

  let passed = 0;

  for (const [name, run] of tests) {
    try {
      run();
      passed++;
      console.log("成功：" + name);
    } catch (error) {
      console.log("失敗：" + name + "：" + error.message);
    }
  }

  console.log("====================");
  console.log("成功件数：" + passed);
  console.log("失敗件数：" + (tests.length - passed));
  console.log("合計：" + passed + " / " + tests.length);
  console.log("====================");

  if (passed !== tests.length) {
    throw new Error("本番RSS取得テスト失敗");
  }
}

