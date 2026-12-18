
// ニュースタイトル翻訳
function translateTitle(title, enabled, language) {

  if (!title) {
    return "";
  }

  if (!enabled || language === "ja") {
    return title;
  }

  try {
    return LanguageApp.translate(title, "", "ja");

  } catch (error) {
    console.log("翻訳処理に失敗しました。");
    return title;
  }
}


// JSON形式で結果を返す
function jsonResponse(data) {

  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}


// Pythonからの接続受付
function doPost(e) {

  try {

    const data = JSON.parse(e.postData.contents);

    const token = PropertiesService
      .getScriptProperties()
      .getProperty("NEWS_API_TOKEN");

    // 認証キーの確認
    if (!token || data.token !== token) {

      return jsonResponse({
        success: false,
        error: "認証エラー"
      });
    }

    // 翻訳処理
    if (data.action === "translate") {

      if (
        typeof data.title !== "string" ||
        data.title.length > 1000 ||
        typeof data.enabled !== "boolean" ||
        !["ja", "en"].includes(data.language)
      ) {

        return jsonResponse({
          success: false,
          error: "入力内容が正しくありません。"
        });
      }

      return jsonResponse({
        success: true,
        title: translateTitle(
          data.title,
          data.enabled,
          data.language
        )
      });
    }

    // 配信済み情報の確認
    if (data.action === "check_delivery") {

      if (
        !Array.isArray(data.urls) ||
        data.urls.length > 10 ||
        !data.urls.every(isValidNewsUrl)
      ) {

        return jsonResponse({
          success: false,
          error: "記事URLが正しくありません。"
        });
      }

      const lock = LockService.getScriptLock();
      lock.waitLock(10000);

      try {

        cleanupDeliveredNews();

        return jsonResponse({
          success: true,
          delivered: data.urls.filter(
            url => isNewsDelivered(url)
          )
        });

      } finally {
        lock.releaseLock();
      }
    }

    // 架空ニュースの重複防止付き配信
    if (data.action === "deliver_test_news") {

      if (
        !Array.isArray(data.articles) ||
        data.articles.length < 1 ||
        data.articles.length > 10 ||
        !data.articles.every(article =>
          article &&
          typeof article.title === "string" &&
          article.title.trim().length > 0 &&
          article.title.length <= 1000 &&
          typeof article.url === "string" &&
          article.url.length <= 2048 &&
          /^https:\/\/example\.invalid\/test\/[a-zA-Z0-9_-]+$/
            .test(article.url)
        )
      ) {

        return jsonResponse({
          success: false,
          error: "テスト記事が正しくありません。"
        });
      }

      try {

        return jsonResponse(
          deliverTestNews(data.articles)
        );

      } catch (error) {

        notifyDeliveryError(
          "テストニュースの配信処理に失敗しました。"
        );

        return jsonResponse({
          success: false,
          error: "LINE配信処理に失敗しました。"
        });
      }
    }

    // 本番ニュースの重複防止付き配信
    if (data.action === "deliver_live_news") {

      return jsonResponse(
        handleLiveNewsRequest(
          data.articles,
          deliverLiveNews,
          notifyDeliveryError
        )
      );
    }

    // 自動配信設定の保存
    // X選択時はアカウント設定も同期する
    if (data.action === "save_schedule") {

      if (!validateScheduleSettings(data.settings)) {

        return jsonResponse({
          success: false,
          error: "自動配信設定が正しくありません。"
        });
      }

      const isX = data.settings.source === "x";

      // Xアカウント設定の事前検証
      if (isX) {

        try {

          validateXAccounts(data.x_accounts);

        } catch (error) {

          return jsonResponse({
            success: false,
            error: "Xアカウント設定が正しくありません。"
          });
        }
      }

      const lock = LockService.getScriptLock();
      lock.waitLock(30000);

      try {

        const saved = saveScheduleWithXAccounts(
          data.settings,
          data.x_accounts
        );

        return jsonResponse({
          success: true,
          ...saved
        });

      } finally {

        lock.releaseLock();

      }
    }

    // 自動配信の最新結果取得
    if (data.action === "get_schedule_result") {

      return jsonResponse({
        success: true,
        result: loadScheduleResult()
      });
    }

    // 未対応の操作
    return jsonResponse({
      success: false,
      error: "未対応の操作です。"
    });

  } catch (error) {

    return jsonResponse({
      success: false,
      error: "処理エラー"
    });
  }
}


// 自動配信設定とXアカウント設定の一括保存
// 呼び出し元でスクリプトロックを取得する
function saveScheduleWithXAccounts(settings, accounts) {

  if (!validateScheduleSettings(settings)) {
    throw new Error("自動配信設定が正しくありません。");
  }

  // RSSの場合は既存の保存処理を利用
  if (settings.source !== "x") {

    return {
      settings: saveScheduleSettings(settings)
    };
  }

  // Xの場合はアカウント設定も確認
  validateXAccounts(accounts);

  const saved = {
    category: settings.category,
    source: settings.source,
    keyword: settings.keyword,
    count: settings.count,
    translate: settings.translate,
    auto: settings.auto,
    delivery_time: settings.delivery_time
  };

  const properties =
    PropertiesService.getScriptProperties();

  const updates = {};

  updates[SCHEDULE_SETTINGS_KEY] =
    JSON.stringify(saved);

  updates[X_ACCOUNTS_KEY] =
    JSON.stringify(accounts);

  // 既存の認証情報や配信履歴は削除しない
  properties.setProperties(updates, false);

  // 保存結果の確認
  const storedSettings = properties.getProperty(
    SCHEDULE_SETTINGS_KEY
  );

  const storedAccounts = properties.getProperty(
    X_ACCOUNTS_KEY
  );

  if (
    storedSettings !== updates[SCHEDULE_SETTINGS_KEY] ||
    storedAccounts !== updates[X_ACCOUNTS_KEY]
  ) {
    throw new Error("X設定の保存確認に失敗しました。");
  }

  return {
    settings: JSON.parse(storedSettings),
    x_accounts: JSON.parse(storedAccounts)
  };
}


// 記事URLの入力確認
function isValidNewsUrl(url) {

  return (
    typeof url === "string" &&
    url.length <= 2048 &&
    /^https?:\/\/[^\s]+$/i.test(url)
  );
}


// 翻訳機能テスト
function testTranslation() {

  const title =
    "Artificial Intelligence and the Future of Work";

  console.log("【翻訳ON】");
  console.log(translateTitle(title, true, "en"));

  console.log("【翻訳OFF】");
  console.log(translateTitle(title, false, "en"));

  console.log("【日本語ニュース】");
  console.log(translateTitle("最新のAI技術", true, "ja"));
}


// 自動配信結果取得テスト
function testGetScheduleResult() {

  const result = loadScheduleResult();

  console.log("【自動配信の最新結果】");
  console.log(JSON.stringify(result, null, 2));
}


// Xアカウント設定同期テスト
// LINE送信・外部API接続なし
function testXScheduleSync() {

  const lock = LockService.getScriptLock();

  lock.waitLock(10000);

  const properties =
    PropertiesService.getScriptProperties();

  const originalSettings = properties.getProperty(
    SCHEDULE_SETTINGS_KEY
  );

  const originalAccounts = properties.getProperty(
    X_ACCOUNTS_KEY
  );

  let passed = 0;

  try {

    const settings = {
      ...getDefaultScheduleSettings(),
      category: "IT",
      source: "x",
      keyword: "AI",
      count: 3,
      auto: false
    };

    const accounts = {
      "IT": ["sample_ai", "sample_tech"],
      "経済": ["sample_economy"],
      "美容": []
    };

    const result = saveScheduleWithXAccounts(
      settings,
      accounts
    );

    // 1. 自動配信設定の保存確認
    if (
      JSON.stringify(result.settings) !==
      JSON.stringify(settings)
    ) {
      throw new Error("自動配信設定テスト失敗");
    }

    passed++;
    console.log("成功：自動配信設定保存");

    // 2. Xアカウント設定の保存確認
    if (
      JSON.stringify(result.x_accounts) !==
      JSON.stringify(accounts)
    ) {
      throw new Error("Xアカウント保存テスト失敗");
    }

    passed++;
    console.log("成功：Xアカウント設定保存");

    // 3. カテゴリー別取得確認
    const itAccounts = loadXAccounts("IT");

    if (
      JSON.stringify(itAccounts) !==
      JSON.stringify(accounts["IT"])
    ) {
      throw new Error("カテゴリー別取得テスト失敗");
    }

    passed++;
    console.log("成功：カテゴリー別取得");

    // 4. 全カテゴリー取得確認
    if (loadXAccounts("すべて").length !== 3) {
      throw new Error("全カテゴリー取得テスト失敗");
    }

    passed++;
    console.log("成功：全カテゴリー取得");

    // 5. 未登録カテゴリー確認
    if (loadXAccounts("美容").length !== 0) {
      throw new Error("未登録カテゴリー確認失敗");
    }

    passed++;
    console.log("成功：未登録カテゴリー確認");

    // 6. 不正アカウント設定の拒否
    let rejected = false;

    try {

      saveScheduleWithXAccounts(
        settings,
        {"IT": ["invalid username!"]}
      );

    } catch (error) {

      rejected = true;
    }

    if (!rejected) {
      throw new Error("不正設定拒否テスト失敗");
    }

    passed++;
    console.log("成功：不正設定拒否");

    // 7. 不正設定による上書き防止
    if (
      properties.getProperty(X_ACCOUNTS_KEY) !==
      JSON.stringify(accounts) ||
      properties.getProperty(SCHEDULE_SETTINGS_KEY) !==
      JSON.stringify(settings)
    ) {
      throw new Error("上書き防止テスト失敗");
    }

    passed++;
    console.log("成功：上書き防止");

    // 8. RSS設定との互換性
    const rssSettings = getDefaultScheduleSettings();

    const rssResult = saveScheduleWithXAccounts(
      rssSettings
    );

    if (
      JSON.stringify(rssResult.settings) !==
      JSON.stringify(rssSettings) ||
      properties.getProperty(X_ACCOUNTS_KEY) !==
      JSON.stringify(accounts)
    ) {
      throw new Error("RSS互換性テスト失敗");
    }

    passed++;
    console.log("成功：RSS互換性");

  } finally {

    try {

      // テスト前の設定に戻す
      if (originalSettings === null) {

        properties.deleteProperty(
          SCHEDULE_SETTINGS_KEY
        );

      } else {

        properties.setProperty(
          SCHEDULE_SETTINGS_KEY,
          originalSettings
        );
      }

      if (originalAccounts === null) {

        properties.deleteProperty(
          X_ACCOUNTS_KEY
        );

      } else {

        properties.setProperty(
          X_ACCOUNTS_KEY,
          originalAccounts
        );
      }

      console.log("テスト前の設定に復元しました");

    } finally {

      lock.releaseLock();

    }
  }

  console.log("====================");
  console.log("成功件数：" + passed);
  console.log("失敗件数：" + (8 - passed));
  console.log("合計：" + passed + " / 8");
  console.log("====================");

  if (passed !== 8) {
    throw new Error("X設定同期テスト失敗");
  }
}


// 本番配信の入力・応答確認
// doPostの認証成功後のみ呼び出す
function handleLiveNewsRequest(articles, deliver, notify) {

  if (
    !Array.isArray(articles) ||
    articles.length < 1 ||
    articles.length > 10 ||
    !articles.every(validateLiveNewsArticle)
  ) {

    return {
      success: false,
      error: "本番ニュースの配信元・記事URL・タイトルが正しくありません。"
    };
  }

  // 配信処理に必要な項目だけを受け渡す
  const payload = articles.map(article => ({
    title: article.title,
    url: article.url,
    source_id: article.source_id
  }));

  try {

    const result = deliver(payload);

    if (
      !result ||
      result.success !== true ||
      result.count !== payload.length ||
      !Number.isInteger(result.sent) ||
      !Number.isInteger(result.duplicates) ||
      !Number.isInteger(result.recovered) ||
      result.sent < 0 ||
      result.duplicates < 0 ||
      result.recovered < 0 ||
      result.recovered > 10 ||
      result.sent + result.duplicates !== result.count
    ) {
      throw new Error("本番配信結果が正しくありません。");
    }

    return {
      success: true,
      count: result.count,
      sent: result.sent,
      duplicates: result.duplicates,
      recovered: result.recovered
    };

  } catch (error) {

    // 送信結果が不明な場合も未確定情報は削除しない
    try {
      notify("本番ニュースの配信処理に失敗しました。");
    } catch (notificationError) {
      console.log("LINEエラー通知に失敗しました。");
    }

    return {
      success: false,
      error: "本番ニュース配信処理に失敗しました。送信状況をご確認ください。"
    };
  }
}


// 本番配信受付の単体テスト
// 外部API接続・LINE送信・実際のデータ変更なし
function testLiveNewsRequest() {

  const article = {
    title: "検証用ニュース",
    source_id: "mynavi",
    url: "https://news.mynavi.jp/article/test/"
  };

  function assert(condition) {
    if (!condition) {
      throw new Error("期待結果と一致しません");
    }
  }

  function setup(mode) {

    const state = {
      calls: 0,
      notifications: 0,
      payload: null
    };

    state.deliver = articles => {

      state.calls++;
      state.payload = articles;

      if (mode === "error") {
        throw new Error("模擬配信エラー");
      }

      if (mode === "invalid") {
        return {
          success: true, count: articles.length,
          sent: 20, duplicates: 0, recovered: 0
        };
      }

      if (mode === "recovered") {
        return {
          success: true, count: articles.length,
          sent: 0, duplicates: articles.length,
          recovered: 1
        };
      }

      return {
        success: true, count: articles.length,
        sent: articles.length, duplicates: 0,
        recovered: 0
      };
    };

    state.notify = () => {
      state.notifications++;
      return true;
    };

    state.run = articles =>
      handleLiveNewsRequest(
        articles, state.deliver, state.notify
      );

    return state;
  }

  function assertRejected(articles) {
    const state = setup();
    assert(state.run(articles).success === false);
    assert(state.calls === 0 && state.notifications === 0);
  }

  const tests = [

    ["正常な本番配信受付", () => {
      const state = setup();
      const result = state.run([article]);
      assert(result.success && result.count === 1 && result.sent === 1);
      assert(state.calls === 1 && state.notifications === 0);
    }],

    ["許可されたRSS4社の一括受付", () => {
      const state = setup();
      const result = state.run([
        article,
        {...article, source_id: "allabout",
          url: "https://news.allabout.co.jp/articles/test/"},
        {...article, source_id: "eff",
          url: "https://www.eff.org/deeplinks/test"},
        {...article, source_id: "globalvoices",
          url: "https://globalvoices.org/test/"}
      ]);
      assert(result.success && result.sent === 4);
      assert(state.calls === 1);
    }],

    ["配信に不要な項目は除外", () => {
      const state = setup();
      state.run([{...article, delivery_allowed: true, author: "検証"}]);
      assert(Object.keys(state.payload[0]).sort().join(",") ===
             "source_id,title,url");
    }],

    ["記事配列なし・0件・11件を拒否", () => {
      assertRejected(null);
      assertRejected([]);
      assertRejected(Array(11).fill(article));
    }],

    ["X本番配信を拒否", () => {
      assertRejected([{title: "検証用X投稿",
        source_id: "x", url: "https://x.com/test/status/123"}]);
    }],

    ["不明な配信元を拒否", () => {
      assertRejected([{...article, source_id: "unknown"}]);
    }],

    ["配信元とURLが異なる記事を拒否", () => {
      assertRejected([{...article, url: "https://www.eff.org/test"}]);
    }],

    ["架空のURLや偽装URLを拒否", () => {
      assertRejected([{...article,
        url: "https://example.invalid/test/sample"}]);
      assertRejected([{...article,
        url: "https://news.mynavi.jp.example.com/test"}]);
    }],

    ["空タイトルを拒否", () => {
      assertRejected([{...article, title: ""}]);
    }],

    ["未確定配信の復旧結果を返す", () => {
      const state = setup("recovered");
      const result = state.run([article]);
      assert(result.success && result.sent === 0 &&
             result.duplicates === 1 && result.recovered === 1);
    }],

    ["配信失敗時はエラーを返す", () => {
      const state = setup("error");
      assert(state.run([article]).success === false);
      assert(state.calls === 1 && state.notifications === 1);
    }],

    ["不正な配信結果を拒否", () => {
      const state = setup("invalid");
      assert(state.run([article]).success === false);
      assert(state.calls === 1 && state.notifications === 1);
    }],

    ["エラー通知失敗時もエラーを返す", () => {
      const result = handleLiveNewsRequest(
        [article],
        () => { throw new Error("配信失敗"); },
        () => { throw new Error("通知失敗"); }
      );
      assert(result.success === false);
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
    throw new Error("本番配信受付テスト失敗");
  }
}

