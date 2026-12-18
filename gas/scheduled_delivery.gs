
// ========================================
// News Collector
// 自動定時配信・設定管理
// ========================================

const SCHEDULE_SETTINGS_KEY = "NEWS_SCHEDULE_SETTINGS";
const SCHEDULE_RESULT_KEY = "NEWS_SCHEDULE_RESULT";
const SCHEDULE_LAST_RUN_KEY = "NEWS_SCHEDULE_LAST_RUN";
const SCHEDULE_TIMEZONE = "Asia/Tokyo";


// ========================================
// 1. 自動配信設定の初期値
// ========================================

function getDefaultScheduleSettings() {

  return {
    category: "総合",
    source: "mynavi",
    keyword: "",
    count: 3,
    translate: true,
    auto: false,
    delivery_time: "06:00"
  };
}


// ========================================
// 2. 入力内容の確認
// ========================================

function validateScheduleSettings(settings) {

  return (
    settings &&
    typeof settings.category === "string" &&
    settings.category.length > 0 &&
    settings.category.length <= 100 &&
    ["mynavi", "allabout", "eff", "globalvoices", "x"]
      .includes(settings.source) &&
    typeof settings.keyword === "string" &&
    settings.keyword.length <= 100 &&
    Number.isInteger(settings.count) &&
    settings.count >= 1 &&
    settings.count <= 10 &&
    typeof settings.translate === "boolean" &&
    typeof settings.auto === "boolean" &&
    typeof settings.delivery_time === "string" &&
    /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/
      .test(settings.delivery_time)
  );
}


// ========================================
// 3. 自動配信設定の保存
// ========================================

function saveScheduleSettings(settings) {

  if (!validateScheduleSettings(settings)) {
    throw new Error("自動配信設定が正しくありません。");
  }

  const saved = {
    category: settings.category,
    source: settings.source,
    keyword: settings.keyword,
    count: settings.count,
    translate: settings.translate,
    auto: settings.auto,
    delivery_time: settings.delivery_time
  };

  PropertiesService
    .getScriptProperties()
    .setProperty(
      SCHEDULE_SETTINGS_KEY,
      JSON.stringify(saved)
    );

  return saved;
}


// ========================================
// 4. 自動配信設定の読み込み
// ========================================

function loadScheduleSettings() {

  const saved = PropertiesService
    .getScriptProperties()
    .getProperty(SCHEDULE_SETTINGS_KEY);

  if (!saved) {
    return getDefaultScheduleSettings();
  }

  const settings = JSON.parse(saved);

  if (!validateScheduleSettings(settings)) {
    throw new Error("保存済み設定が正しくありません。");
  }

  return settings;
}


// ========================================
// 5. 最新実行結果の保存
// ========================================

function saveScheduleResult(result) {

  PropertiesService
    .getScriptProperties()
    .setProperty(
      SCHEDULE_RESULT_KEY,
      JSON.stringify(result)
    );

  return result;
}


// ========================================
// 6. 最新実行結果の読み込み
// ========================================

function loadScheduleResult() {

  const saved = PropertiesService
    .getScriptProperties()
    .getProperty(SCHEDULE_RESULT_KEY);

  if (!saved) {

    return {
      status: "待機中",
      last_run: "－",
      count: 0,
      sent: 0,
      duplicates: 0,
      line_result: "－"
    };
  }

  return JSON.parse(saved);
}


// ========================================
// 7. 日本時間の取得
// ========================================

function getScheduleDateTime(now) {

  return {
    date: Utilities.formatDate(
      now,
      SCHEDULE_TIMEZONE,
      "yyyyMMdd"
    ),

    time: Utilities.formatDate(
      now,
      SCHEDULE_TIMEZONE,
      "HH:mm"
    ),

    timestamp: Utilities.formatDate(
      now,
      SCHEDULE_TIMEZONE,
      "yyyy/MM/dd HH:mm:ss"
    )
  };
}


// ========================================
// 8. 自動配信用の架空ニュース作成
// ========================================

function createScheduledTestNews(settings, dateKey) {

  if (!validateScheduleSettings(settings)) {
    throw new Error("ニュース取得設定が正しくありません。");
  }

  if (!/^\d{8}$/.test(dateKey)) {
    throw new Error("日付形式が正しくありません。");
  }

  // Xの人気投稿テスト
  if (settings.source === "x") {

    return collectXTestNews(
      settings,
      dateKey
    );
  }

  // RSSニュースのテスト
  const articles = [];

  const language =
    ["eff", "globalvoices"].includes(settings.source)
      ? "en"
      : "ja";

  for (let number = 1; number <= settings.count; number++) {

    const originalTitle = language === "en"
      ? "Sample Technology News " + number
      : "架空の最新ニュース " + number;

    let title = translateTitle(
      originalTitle,
      settings.translate,
      language
    );

    if (title !== originalTitle) {
      title += " ※翻訳";
    }

    articles.push({
      title: title,
      url: "https://example.invalid/test/auto-"
        + dateKey + "-" + number
    });
  }

  return articles;
}


// ========================================
// 9. 自動実行条件の確認
// ========================================

function shouldRunScheduledDelivery(
  settings,
  dateTime,
  lastRunDate
) {

  if (!settings.auto) {
    return false;
  }

  if (lastRunDate === dateTime.date) {
    return false;
  }

  if (dateTime.time < settings.delivery_time) {
    return false;
  }

  return true;
}


// ========================================
// 10. 自動定時配信の実行
// ========================================

function checkScheduledDelivery() {

  const properties =
    PropertiesService.getScriptProperties();

  const lock = LockService.getScriptLock();

  let claimed = false;
  let dateTime = null;
  let settings = null;

  try {

    // 同時実行防止
    if (!lock.tryLock(1000)) {
      return;
    }

    try {

      settings = loadScheduleSettings();

      dateTime = getScheduleDateTime(new Date());

      const lastRunDate = properties.getProperty(
        SCHEDULE_LAST_RUN_KEY
      );

      if (!shouldRunScheduledDelivery(
        settings,
        dateTime,
        lastRunDate
      )) {
        return;
      }

      // 1日1回の実行制御
      // エラー時も自動再試行しない
      properties.setProperty(
        SCHEDULE_LAST_RUN_KEY,
        dateTime.date
      );

      claimed = true;

      saveScheduleResult({
        status: "実行中",
        last_run: dateTime.timestamp,
        count: 0,
        sent: 0,
        duplicates: 0,
        line_result: "未送信"
      });

    } finally {

      lock.releaseLock();

    }

    // 利用許諾確認前は架空ニュースのみ
    const articles = createScheduledTestNews(
      settings,
      dateTime.date
    );

    // 対象記事が0件の場合はLINE送信しない
    if (articles.length === 0) {

      saveScheduleResult({
        status: "完了",
        last_run: dateTime.timestamp,
        count: 0,
        sent: 0,
        duplicates: 0,
        line_result: "対象記事なし"
      });

      console.log("自動定時配信：対象記事なし");

      return;
    }

    // 既存の重複防止・LINE一括配信を利用
    const result = deliverTestNews(articles);

    if (
      !result ||
      result.success !== true ||
      result.count !== articles.length ||
      !Number.isInteger(result.sent) ||
      !Number.isInteger(result.duplicates) ||
      result.sent < 0 ||
      result.duplicates < 0 ||
      result.sent + result.duplicates !== result.count
    ) {
      throw new Error("配信結果が正しくありません。");
    }

    saveScheduleResult({
      status: "完了",
      last_run: dateTime.timestamp,
      count: result.count,
      sent: result.sent,
      duplicates: result.duplicates,
      line_result:
        "配信：" + result.sent + "件 / "
        + "重複除外：" + result.duplicates + "件"
    });

    console.log("自動定時配信：完了");

  } catch (error) {

    if (claimed) {

      try {

        saveScheduleResult({
          status: "エラー",
          last_run: dateTime.timestamp,
          count: 0,
          sent: 0,
          duplicates: 0,
          line_result: "処理失敗・送信状況要確認"
        });

      } catch (saveError) {

        console.log("実行結果の保存に失敗しました。");

      }
    }

    try {

      notifyDeliveryError(
        "自動定時配信に失敗しました。"
      );

    } catch (notificationError) {

      console.log("エラー通知に失敗しました。");

    }

    console.log("自動定時配信：エラー");

  }
}


// ========================================
// 11. 自動実行トリガーの設定
// ========================================

function setupScheduleTrigger() {

  const lock = LockService.getScriptLock();

  lock.waitLock(10000);

  try {

    const triggers = ScriptApp.getProjectTriggers();

    const existing = triggers.filter(trigger =>
      trigger.getHandlerFunction()
        === "checkScheduledDelivery"
    );

    if (existing.length > 0) {

      // 重複トリガーだけ削除
      existing.slice(1).forEach(trigger => {

        ScriptApp.deleteTrigger(trigger);

      });

      console.log("自動実行トリガー：設定済み");

      return;
    }

    ScriptApp
      .newTrigger("checkScheduledDelivery")
      .timeBased()
      .everyMinutes(5)
      .create();

    console.log("自動実行トリガー：設定完了");

  } finally {

    lock.releaseLock();

  }
}


// ========================================
// 12. 自動実行トリガーの削除
// ========================================

function removeScheduleTrigger() {

  const lock = LockService.getScriptLock();

  lock.waitLock(10000);

  try {

    ScriptApp.getProjectTriggers()
      .filter(trigger =>
        trigger.getHandlerFunction()
          === "checkScheduledDelivery"
      )
      .forEach(trigger => {

        ScriptApp.deleteTrigger(trigger);

      });

    console.log("自動実行トリガー：削除完了");

  } finally {

    lock.releaseLock();

  }
}


// ========================================
// 13. 設定保存テスト
// ========================================

function testScheduleSettings() {

  const lock = LockService.getScriptLock();

  lock.waitLock(10000);

  const properties =
    PropertiesService.getScriptProperties();

  const original = properties.getProperty(
    SCHEDULE_SETTINGS_KEY
  );

  try {

    const settings = getDefaultScheduleSettings();

    settings.auto = false;
    settings.delivery_time = "08:30";

    saveScheduleSettings(settings);

    const loaded = loadScheduleSettings();

    if (
      JSON.stringify(loaded)
        !== JSON.stringify(settings)
    ) {
      throw new Error("設定保存テスト失敗");
    }

    console.log("設定保存テスト：成功");

  } finally {

    try {

      if (original === null) {

        properties.deleteProperty(
          SCHEDULE_SETTINGS_KEY
        );

      } else {

        properties.setProperty(
          SCHEDULE_SETTINGS_KEY,
          original
        );

      }

    } finally {

      lock.releaseLock();

    }
  }
}


// ========================================
// 14. 自動実行条件テスト
// ========================================

function testScheduledDelivery() {

  const settings = getDefaultScheduleSettings();

  settings.auto = true;
  settings.delivery_time = "08:30";

  const tests = [

    {
      name: "自動配信OFF",
      settings: { ...settings, auto: false },
      dateTime: { date: "20990101", time: "08:30" },
      lastRun: null,
      expected: false
    },

    {
      name: "配信時刻前",
      settings: settings,
      dateTime: { date: "20990101", time: "08:29" },
      lastRun: null,
      expected: false
    },

    {
      name: "配信時刻一致",
      settings: settings,
      dateTime: { date: "20990101", time: "08:30" },
      lastRun: null,
      expected: true
    },

    {
      name: "配信時刻経過",
      settings: settings,
      dateTime: { date: "20990101", time: "08:34" },
      lastRun: null,
      expected: true
    },

    {
      name: "同日実行済み",
      settings: settings,
      dateTime: { date: "20990101", time: "08:35" },
      lastRun: "20990101",
      expected: false
    },

    {
      name: "翌日実行",
      settings: settings,
      dateTime: { date: "20990102", time: "08:30" },
      lastRun: "20990101",
      expected: true
    },

    {
      name: "午前0時配信",
      settings: {
        ...settings,
        delivery_time: "00:00"
      },
      dateTime: { date: "20990102", time: "00:00" },
      lastRun: "20990101",
      expected: true
    }

  ];

  let passed = 0;

  tests.forEach(test => {

    const actual = shouldRunScheduledDelivery(
      test.settings,
      test.dateTime,
      test.lastRun
    );

    if (actual === test.expected) {

      passed++;

      console.log("成功：" + test.name);

    } else {

      console.log("失敗：" + test.name);

    }
  });

  // RSS架空ニュース作成テスト
  const articles = createScheduledTestNews(
    { ...settings, translate: false },
    "20990101"
  );

  if (
    articles.length === settings.count &&
    new Set(articles.map(article => article.url)).size
      === settings.count &&
    articles.every(article =>
      article.url.startsWith(
        "https://example.invalid/test/auto-20990101-"
      )
    )
  ) {

    passed++;

    console.log("成功：架空ニュース作成");

  } else {

    console.log("失敗：架空ニュース作成");

  }

  // X自動配信設定
  const xSettings = {
    ...settings,
    source: "x",
    category: "IT",
    keyword: "AI",
    translate: false
  };

  // X設定検証テスト
  if (validateScheduleSettings(xSettings)) {

    passed++;

    console.log("成功：X設定検証");

  } else {

    console.log("失敗：X設定検証");

  }

  // X架空投稿作成テスト
  const xArticles = createScheduledTestNews(
    xSettings,
    "20990101"
  );

  if (
    xArticles.length === xSettings.count &&
    new Set(xArticles.map(article => article.url)).size
      === xSettings.count &&
    xArticles.every(article =>
      article.title.includes("AI") &&
      /^https:\/\/example\.invalid\/test\/x-20981231-[a-z0-9_]{1,15}-(?:[1-9]|10)$/.test(article.url)
    )
  ) {

    passed++;

    console.log("成功：X架空投稿作成");

  } else {

    console.log("失敗：X架空投稿作成");

  }

  // X対象記事0件テスト
  const emptyArticles = createScheduledTestNews(
    {
      ...xSettings,
      keyword: "NO_MATCH_987654321"
    },
    "20990101"
  );

  if (emptyArticles.length === 0) {

    passed++;

    console.log("成功：X対象記事0件");

  } else {

    console.log("失敗：X対象記事0件");

  }

  const total = tests.length + 4;

  console.log("====================");
  console.log("成功件数：" + passed);
  console.log("失敗件数：" + (total - passed));
  console.log("合計：" + passed + " / " + total);
  console.log("====================");

  if (passed !== total) {
    throw new Error("自動実行条件テスト失敗");
  }
}
