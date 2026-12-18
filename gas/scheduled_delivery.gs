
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
// 10. 本番・テスト自動定時配信
// ========================================

// スクリプトプロパティの値がONの場合にのみ
// RSSの自動本番配信を許可する（未設定時はテスト）
// Xは常に既存のテスト配信のまま
const SCHEDULE_LIVE_GATE_KEY = "NEWS_LIVE_SCHEDULE_ENABLED";
const SCHEDULE_LIVE_RECOVERY_KEY = "NEWS_LIVE_RECOVERY_ATTEMPT";


// 本番・テスト配信モードの確認
function getScheduledDeliveryMode(settings, gateValue) {

  if (!validateScheduleSettings(settings)) {
    throw new Error("自動配信設定が正しくありません");
  }

  if (settings.source === "x" || gateValue !== "ON") {
    return "test";
  }

  if (!isLiveSourceAllowed(settings.source)) {
    throw new Error("自動本番配信が許可されていません");
  }

  return "live";
}


// Pythonの既存結果形式を維持しつつ、本番とテストを区別
function getScheduledLineResultText(mode, text) {

  return mode === "live" ? "【本番】" + text : text;
}


// 自動配信の記事取得と配信（依存処理を受け取る）
function runScheduledNewsBatch(settings, dateKey, mode, env) {

  if (!["test", "live"].includes(mode)) {
    throw new Error("配信モードが正しくありません");
  }

  // Xが本番経路に入ることを二重に防止
  if (mode === "live" && !isLiveSourceAllowed(settings.source)) {
    throw new Error("本番配信が許可されていません");
  }

  const articles = mode === "live"
    ? env.collectLive(settings)
    : env.collectTest(settings, dateKey);

  if (
    !Array.isArray(articles) ||
    articles.length > settings.count
  ) {
    throw new Error("取得結果が正しくありません");
  }

  // 対象記事が0件の場合はLINE送信しない
  if (articles.length === 0) {

    return {
      count: 0,
      sent: 0,
      duplicates: 0,
      recovered: 0,
      line_result: getScheduledLineResultText(
        mode, "対象記事なし"
      )
    };
  }

  const result = mode === "live"
    ? env.deliverLive(articles)
    : env.deliverTest(articles);

  if (
    !result ||
    result.success !== true ||
    result.count !== articles.length ||
    !Number.isInteger(result.sent) ||
    !Number.isInteger(result.duplicates) ||
    result.sent < 0 ||
    result.duplicates < 0 ||
    result.sent + result.duplicates !== result.count ||
    (
      mode === "live" &&
      (
        !Number.isInteger(result.recovered) ||
        result.recovered < 0 ||
        result.recovered > 10
      )
    )
  ) {
    throw new Error("配信結果が正しくありません");
  }

  const recovered = mode === "live"
    ? result.recovered
    : 0;

  let text =
    "配信：" + result.sent + "件 / " +
    "重複除外：" + result.duplicates + "件";

  if (recovered > 0) {
    text += " / 前回分の復旧：" + recovered + "件";
  }

  return {
    count: result.count,
    sent: result.sent,
    duplicates: result.duplicates,
    recovered: recovered,
    line_result: getScheduledLineResultText(mode, text)
  };
}


// 自動本番配信の未確定分だけを復旧する
// 呼び出し元がスクリプトロックを取得済みであること
// 同じ未確定バッチの自動復旧は最大1回。失敗時は手動確認。
function tryScheduledLiveRecovery(
  properties,
  dateTime,
  recover,
  saveResult
) {

  const raw = properties.getProperty(LIVE_PENDING_PROPERTY);

  if (raw === null) {
    return false;
  }

  const fingerprint = createArticleKey(raw);

  if (
    properties.getProperty(SCHEDULE_LIVE_RECOVERY_KEY)
      === fingerprint
  ) {
    // 新規配信よりも未確定配信の解決を優先
    return true;
  }

  // 自動復旧を試みたことを送信より先に保存
  properties.setProperty(
    SCHEDULE_LIVE_RECOVERY_KEY,
    fingerprint
  );

  try {

    const recovered = recover();

    if (
      !Number.isInteger(recovered) ||
      recovered < 1 ||
      recovered > 10
    ) {
      throw new Error("復旧結果が正しくありません");
    }

    saveResult({
      status: "復旧完了",
      last_run: dateTime.timestamp,
      count: recovered,
      sent: recovered,
      duplicates: 0,
      line_result: getScheduledLineResultText(
        "live", "前回分の復旧：" + recovered + "件"
      )
    });

    console.log("自動本番配信：未確定分の復旧完了");

  } catch (error) {

    // 23時間超過・送信先変更・再送失敗などは手動確認へ
    // 未確定データは削除しない
    saveResult({
      status: "エラー",
      last_run: dateTime.timestamp,
      count: 0,
      sent: 0,
      duplicates: 0,
      line_result: getScheduledLineResultText(
        "live", "未確定配信の復旧失敗・手動確認が必要です"
      )
    });

    console.log("自動本番配信：未確定分の手動確認が必要");
  }

  // 今回は前回分の復旧のみ。新規配信は次のトリガーで判定。
  return true;
}


// 自動定時配信の実行
function checkScheduledDelivery() {

  const properties =
    PropertiesService.getScriptProperties();

  const lock = LockService.getScriptLock();

  let claimed = false;
  let dateTime = null;
  let settings = null;
  let mode = "test";

  try {

    // 同時実行防止
    if (!lock.tryLock(1000)) {
      return;
    }

    try {

      settings = loadScheduleSettings();
      dateTime = getScheduleDateTime(new Date());

      if (!settings.auto) {
        return;
      }

      mode = getScheduledDeliveryMode(
        settings,
        properties.getProperty(SCHEDULE_LIVE_GATE_KEY)
      );

      // 本番自動配信ONの場合のみ、時刻判定より先に
      // 既存の未確定本番配信を安全に復旧
      if (
        mode === "live" &&
        tryScheduledLiveRecovery(
          properties,
          dateTime,
          () => recoverPendingLiveNews(
            createLiveDeliveryEnvironment()
          ),
          saveScheduleResult
        )
      ) {
        return;
      }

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
      // 新規の記事取得・配信はエラー時も自動再試行しない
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
        line_result: getScheduledLineResultText(
          mode, "未送信"
        )
      });

    } finally {

      lock.releaseLock();

    }

    // 本番・テストの各配信関数が共通スクリプトロックを取得
    // 外側のロックは先に解除しておく
    const result = runScheduledNewsBatch(
      settings,
      dateTime.date,
      mode,
      {
        collectTest: createScheduledTestNews,
        collectLive: collectLiveRssNews,
        deliverTest: deliverTestNews,

        deliverLive: articles => {

          // RSS取得中に本番自動配信OFFになった場合は送信しない
          if (properties.getProperty(SCHEDULE_LIVE_GATE_KEY) !== "ON") {
            throw new Error("本番自動配信が無効になりました");
          }

          return deliverLiveNews(articles);
        }
      }
    );

    saveScheduleResult({
      status: "完了",
      last_run: dateTime.timestamp,
      ...result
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
          line_result: getScheduledLineResultText(
            mode, "処理失敗・送信状況要確認"
          )
        });

      } catch (saveError) {

        console.log("実行結果の保存に失敗しました。");

      }

      try {

        notifyDeliveryError(
          "自動定時配信に失敗しました。"
        );

      } catch (notificationError) {

        console.log("エラー通知に失敗しました。");

      }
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


// ========================================
// 15. 本番自動配信の単体テスト
// ========================================
// 外部API接続・LINE送信・実際の保存データ変更なし
function testScheduledLiveDelivery() {

  const settings = {
    ...getDefaultScheduleSettings(),
    auto: true,
    translate: false
  };

  const liveArticle = {
    title: "本番配信検証用",
    source_id: "mynavi",
    url: "https://news.mynavi.jp/article/test/"
  };

  const testArticle = {
    title: "架空ニュース",
    url: "https://example.invalid/test/auto-test"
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

  function fakeEnv(mode) {

    const calls = [];
    const env = {
      calls: calls,

      collectLive: () => {
        calls.push("collectLive");
        return mode === "empty" ? [] : [liveArticle];
      },

      collectTest: () => {
        calls.push("collectTest");
        return mode === "empty" ? [] : [testArticle];
      },

      deliverLive: articles => {

        calls.push("deliverLive");

        if (mode === "fail") {
          throw new Error("模擬送信エラー");
        }

        return {
          success: true,
          count: articles.length,
          sent: mode === "duplicate" ? 0 : articles.length,
          duplicates: mode === "duplicate" ? articles.length : 0,
          recovered: mode === "recovered" ? 1 : 0
        };
      },

      deliverTest: articles => {

        calls.push("deliverTest");

        return {
          success: true,
          count: articles.length,
          sent: articles.length,
          duplicates: 0
        };
      }
    };

    return env;
  }

  function fakeRecovery(fail) {

    const values = new Map();
    const results = [];

    let calls = 0;

    const properties = {
      getProperty: key =>
        values.has(key) ? values.get(key) : null,

      setProperty: (key, value) => values.set(key, value)
    };

    const dateTime = {
      timestamp: "2099/01/01 06:00:00"
    };

    return {
      values: values,
      results: results,
      calls: () => calls,

      run: () => tryScheduledLiveRecovery(
        properties,
        dateTime,
        () => {
          calls++;
          if (fail) {
            throw new Error("模擬復旧エラー");
          }
          values.delete(LIVE_PENDING_PROPERTY);
          return 1;
        },
        result => results.push(result)
      )
    };
  }

  const tests = [

    ["本番ゲート未設定はテスト配信", () => {
      assert(getScheduledDeliveryMode(settings, null) === "test");
    }],

    ["本番ゲートOFFはテスト配信", () => {
      assert(getScheduledDeliveryMode(settings, "OFF") === "test");
      assert(getScheduledDeliveryMode(settings, "on") === "test");
    }],

    ["許可RSS4社のゲートONは本番配信", () => {
      for (const source of ["mynavi", "allabout", "eff", "globalvoices"]) {
        assert(getScheduledDeliveryMode({
          ...settings, source: source
        }, "ON") === "live");
      }
    }],

    ["Xは本番ゲートONでもテスト配信", () => {
      assert(getScheduledDeliveryMode({
        ...settings, source: "x"
      }, "ON") === "test");
    }],

    ["RSS本番取得と配信の連携", () => {
      const env = fakeEnv();
      const result = runScheduledNewsBatch(
        settings, "20990101", "live", env
      );
      assert(env.calls.join(",") === "collectLive,deliverLive");
      assert(result.count === 1 && result.sent === 1);
      assert(result.line_result.startsWith("【本番】"));
    }],

    ["既存テスト配信の維持", () => {
      const env = fakeEnv();
      const result = runScheduledNewsBatch(
        settings, "20990101", "test", env
      );
      assert(env.calls.join(",") === "collectTest,deliverTest");
      assert(result.sent === 1);
      assert(!result.line_result.startsWith("【本番】"));
    }],

    ["本番経路からXを二重拒否", () => {
      const env = fakeEnv();
      assert(rejects(() => runScheduledNewsBatch(
        {...settings, source: "x"},
        "20990101", "live", env
      )));
      assert(env.calls.length === 0);
    }],

    ["本番対象記事0件は送信しない", () => {
      const env = fakeEnv("empty");
      const result = runScheduledNewsBatch(
        settings, "20990101", "live", env
      );
      assert(env.calls.join(",") === "collectLive");
      assert(result.count === 0 && result.sent === 0);
      assert(result.line_result === "【本番】対象記事なし");
    }],

    ["重複配信除外の結果表示", () => {
      const env = fakeEnv("duplicate");
      const result = runScheduledNewsBatch(
        settings, "20990101", "live", env
      );
      assert(result.sent === 0 && result.duplicates === 1);
    }],

    ["復旧件数の結果表示", () => {
      const env = fakeEnv("recovered");
      const result = runScheduledNewsBatch(
        settings, "20990101", "live", env
      );
      assert(result.recovered === 1);
      assert(result.line_result.includes("前回分の復旧：1件"));
    }],

    ["配信エラーを呼び出し元へ返す", () => {
      const env = fakeEnv("fail");
      assert(rejects(() => runScheduledNewsBatch(
        settings, "20990101", "live", env
      )));
      assert(env.calls.join(",") === "collectLive,deliverLive");
    }],

    ["不正な配信結果を拒否", () => {
      const env = fakeEnv();
      env.deliverLive = () => ({
        success: true, count: 1, sent: 2,
        duplicates: 0, recovered: 0
      });
      assert(rejects(() => runScheduledNewsBatch(
        settings, "20990101", "live", env
      )));
    }],

    ["未確定本番配信がない場合は新規実行可能", () => {
      const recovery = fakeRecovery(false);
      assert(recovery.run() === false);
      assert(recovery.calls() === 0);
    }],

    ["未確定本番配信を先に復旧", () => {
      const recovery = fakeRecovery(false);
      recovery.values.set(LIVE_PENDING_PROPERTY, "mock-pending");
      assert(recovery.run() === true);
      assert(recovery.calls() === 1);
      assert(recovery.results[0].status === "復旧完了");
      assert(recovery.run() === false);
    }],

    ["自動復旧は同一バッチにつき1回、失敗後は手動確認", () => {
      const recovery = fakeRecovery(true);
      recovery.values.set(LIVE_PENDING_PROPERTY, "mock-pending");
      assert(recovery.run() === true);
      assert(recovery.run() === true);
      assert(recovery.calls() === 1);
      assert(recovery.results[0].status === "エラー");
      assert(recovery.values.has(LIVE_PENDING_PROPERTY));
    }],

    ["既存テスト用未確定データは対象外", () => {
      const recovery = fakeRecovery(false);
      recovery.values.set("PENDING_NEWS_BATCH", "mock-test");
      assert(recovery.run() === false);
      assert(recovery.calls() === 0);
      assert(recovery.values.has("PENDING_NEWS_BATCH"));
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
    throw new Error("自動本番配信テスト失敗");
  }
}

