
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
