
// GASからLINEへメッセージを送信
function sendLineMessage(message, retryKey) {

  const properties = PropertiesService.getScriptProperties();

  const token = properties.getProperty(
    "LINE_CHANNEL_ACCESS_TOKEN"
  );

  const userId = properties.getProperty(
    "LINE_USER_ID"
  );

  if (!token || !userId) {
    throw new Error("LINE認証情報が未設定です");
  }

  if (
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 5000
  ) {
    throw new Error("送信内容が正しくありません");
  }

  const response = UrlFetchApp.fetch(
    "https://api.line.me/v2/bot/message/push",
    {
      method: "post",
      contentType: "application/json",

      headers: {
        "Authorization": "Bearer " + token,
        "X-Line-Retry-Key": retryKey || Utilities.getUuid()
      },

      payload: JSON.stringify({
        to: userId,
        messages: [
          {
            type: "text",
            text: message
          }
        ]
      }),

      muteHttpExceptions: true
    }
  );

  const status = response.getResponseCode();

  if (status === 200) {
    return true;
  }

  if (status === 409) {

    const headers = response.getAllHeaders();

    const accepted = Object.keys(headers).some(
      key =>
        key.toLowerCase() === "x-line-accepted-request-id" &&
        Boolean(headers[key])
    );

    if (accepted) {
      return true;
    }
  }

  throw new Error("LINE送信エラー：HTTP " + status);
}


// 複数記事を1通にまとめる
function buildBatchNewsMessage(articles) {

  const date = Utilities.formatDate(
    new Date(),
    "Asia/Tokyo",
    "yyyy/MM/dd HH:mm"
  );

  const messages = articles.map(article => [
    "📰 " + article.title,
    "📅 " + date,
    article.url
  ].join("\n"));

  const message =
    "【テスト配信・架空ニュース】\n\n" +
    messages.join("\n\n──────────\n\n");

  if (message.length > 5000) {
    throw new Error(
      "LINEの文字数上限を超えています。取得件数を減らしてください"
    );
  }

  return message;
}


// 架空ニュースURLの確認
function isTestDeliveryUrl(url) {

  return (
    typeof url === "string" &&
    url.length <= 2048 &&
    /^https:\/\/example\.invalid\/test\/[a-zA-Z0-9_-]+$/
      .test(url)
  );
}


// 未確定配信データの検証
function validatePendingNewsBatch(pending, now) {

  if (
    !pending ||
    typeof pending.key !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(pending.key) ||
    !Number.isFinite(pending.created) ||
    pending.created <= 0 ||
    pending.created > now ||
    typeof pending.message !== "string" ||
    !pending.message.startsWith(
      "【テスト配信・架空ニュース】"
    ) ||
    pending.message.length > 5000 ||
    !Array.isArray(pending.urls) ||
    pending.urls.length < 1 ||
    pending.urls.length > 10 ||
    !pending.urls.every(isTestDeliveryUrl) ||
    new Set(pending.urls).size !== pending.urls.length
  ) {
    throw new Error(
      "未確定配信データが不正です。手動確認が必要です"
    );
  }

  if (
    now - pending.created >=
    23 * 60 * 60 * 1000
  ) {
    throw new Error(
      "前回の送信結果が未確定です。手動確認が必要です"
    );
  }

  return true;
}


// 未確定配信の再実行条件を確認
function validatePendingNewsRequest(
  articles,
  pending,
  deliveredCheck
) {

  const requestedUrls = new Set(
    articles.map(article => article.url)
  );

  const pendingUrls = new Set(
    pending.urls
  );

  // 前回の未確定記事がすべて含まれていること
  for (const url of pendingUrls) {

    if (!requestedUrls.has(url)) {
      throw new Error(
        "前回と同じ記事を指定して再実行してください"
      );
    }
  }

  // 未確定記事以外は配信済みの記事だけ許可
  for (const url of requestedUrls) {

    if (
      !pendingUrls.has(url) &&
      !deliveredCheck(url)
    ) {
      throw new Error(
        "未確定配信があります。新しい記事を追加せず再実行してください"
      );
    }
  }

  return true;
}


// 架空ニュース専用の重複防止付き一括配信
function deliverTestNews(articles) {

  if (
    !Array.isArray(articles) ||
    articles.length < 1 ||
    articles.length > 10
  ) {
    throw new Error("記事件数が正しくありません");
  }

  // 本番配信制限
  if (!articles.every(article =>
    article &&
    typeof article.title === "string" &&
    article.title.trim() &&
    article.title.length <= 1000 &&
    isTestDeliveryUrl(article.url)
  )) {
    throw new Error("本番ニュースは配信制限中です");
  }

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {

    cleanupDeliveredNews();

    const properties =
      PropertiesService.getScriptProperties();

    const pendingProperty = "PENDING_NEWS_BATCH";

    const saved = properties.getProperty(
      pendingProperty
    );

    // 前回の未確定配信を確認
    if (saved) {

      const pending = JSON.parse(saved);

      validatePendingNewsBatch(
        pending,
        Date.now()
      );

      validatePendingNewsRequest(
        articles,
        pending,
        isNewsDelivered
      );

      // 前回と同じ内容・同じリトライキーを使用
      sendLineMessage(
        pending.message,
        pending.key
      );

      for (const url of pending.urls) {
        markNewsDelivered(url);
      }

      properties.deleteProperty(pendingProperty);

      return {
        success: true,
        count: articles.length,
        sent: pending.urls.length,
        duplicates:
          articles.length - pending.urls.length
      };
    }

    const newArticles = [];
    const seen = new Set();

    let duplicates = 0;

    for (const article of articles) {

      if (
        seen.has(article.url) ||
        isNewsDelivered(article.url)
      ) {
        duplicates++;
        continue;
      }

      // 旧方式の未確定送信がないか確認
      const oldRetryProperty =
        "RETRY_" + createArticleKey(article.url);

      if (properties.getProperty(oldRetryProperty)) {
        throw new Error(
          "旧方式の未確定配信があります。手動確認が必要です"
        );
      }

      seen.add(article.url);
      newArticles.push(article);
    }

    // 全記事が重複している場合は通知しない
    if (newArticles.length === 0) {

      return {
        success: true,
        count: articles.length,
        sent: 0,
        duplicates: duplicates
      };
    }

    // 新規記事を1通にまとめる
    const message = buildBatchNewsMessage(
      newArticles
    );

    const pending = {
      key: Utilities.getUuid(),
      created: Date.now(),
      message: message,
      urls: newArticles.map(article => article.url)
    };

    const pendingJson = JSON.stringify(pending);

    // GASのプロパティ保存容量を確認
    if (
      Utilities.newBlob(pendingJson)
        .getBytes().length > 9000
    ) {
      throw new Error(
        "配信データが大きすぎます。取得件数を減らしてください"
      );
    }

    // 送信前にリトライ情報を保存
    properties.setProperty(
      pendingProperty,
      pendingJson
    );

    // LINE送信は1回だけ
    sendLineMessage(
      pending.message,
      pending.key
    );

    // LINE送信受付成功後のみ記録
    for (const article of newArticles) {
      markNewsDelivered(article.url);
    }

    properties.deleteProperty(
      pendingProperty
    );

    return {
      success: true,
      count: articles.length,
      sent: newArticles.length,
      duplicates: duplicates
    };

  } finally {

    lock.releaseLock();
  }
}


// ========================================
// 本番ニュース専用配信
// ========================================

const LIVE_PENDING_PROPERTY = "PENDING_LIVE_NEWS_BATCH";
const LIVE_PENDING_LIMIT_MS = 23 * 60 * 60 * 1000;
const LIVE_NEWS_HEADER = "【ニュース配信】";


// 本番ニュースを1通にまとめる
function buildLiveNewsMessage(articles, now) {

  const sourceNames = {
    mynavi: "マイナビニュース",
    allabout: "All About",
    eff: "EFF",
    globalvoices: "Global Voices"
  };

  const date = Utilities.formatDate(
    new Date(now), "Asia/Tokyo", "yyyy/MM/dd HH:mm"
  );

  const lines = articles.map(article => [

    "📰 " + article.title.trim().replace(/\s+/g, " "),
    "配信元：" + sourceNames[article.source_id],
    article.url

  ].join("\n"));

  const message =
    LIVE_NEWS_HEADER + "\n配信日時：" + date + "\n\n" +
    lines.join("\n\n──────────\n\n");

  if (message.length > 5000) {
    throw new Error(
      "LINEの文字数上限を超えています。取得件数を減らしてください"
    );
  }

  return message;
}


// LINE送信先・認証情報の変更を検知するための識別値
// 認証情報そのものは未確定データに保存しない
function getLiveLineIdentity(properties) {

  const token = properties.getProperty(
    "LINE_CHANNEL_ACCESS_TOKEN"
  );

  const userId = properties.getProperty("LINE_USER_ID");

  if (!token || !userId) {
    throw new Error("LINE認証情報が未設定です");
  }

  return createArticleKey(JSON.stringify([token, userId]));
}


// 本番・テストで共通のスクリプトロックを使用する
function withLiveNewsLock(work) {

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}


// 本番配信時の保存・送信処理
function createLiveDeliveryEnvironment() {

  const properties =
    PropertiesService.getScriptProperties();

  return {
    properties: properties,
    now: () => Date.now(),
    uuid: () => Utilities.getUuid(),
    identity: () => getLiveLineIdentity(properties),
    cleanup: () => cleanupDeliveredNews(),
    isDelivered: url => isNewsDelivered(url),
    markDelivered: url => markNewsDelivered(url),
    send: (message, key) => sendLineMessage(message, key)
  };
}


// 本番の未確定配信データを検証する
function validatePendingLiveNewsBatch(pending, now) {

  if (
    !pending ||
    typeof pending.key !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(pending.key) ||
    !Number.isFinite(pending.created) ||
    pending.created <= 0 ||
    pending.created > now ||
    typeof pending.identity !== "string" ||
    !/^DELIVERED_[0-9a-f]{64}$/.test(pending.identity) ||
    typeof pending.message !== "string" ||
    !pending.message.startsWith(LIVE_NEWS_HEADER + "\n") ||
    pending.message.length > 5000 ||
    !Array.isArray(pending.entries) ||
    pending.entries.length < 1 ||
    pending.entries.length > 10 ||
    !pending.entries.every(entry =>
      entry &&
      isAllowedLiveNewsUrl(entry.source_id, entry.url)
    )
  ) {
    throw new Error(
      "本番の未確定配信データが不正、または利用許可が変更されています。手動確認が必要です"
    );
  }

  const urls = pending.entries.map(entry => entry.url);

  // 保存された送信内容と記事URLを照合
  const messageUrls = pending.message.split("\n")
    .filter(line => /^https:\/\//.test(line));

  if (
    new Set(urls).size !== urls.length ||
    JSON.stringify(messageUrls) !== JSON.stringify(urls)
  ) {
    throw new Error(
      "未確定配信の記事情報が一致しません。手動確認が必要です"
    );
  }

  if (now - pending.created >= LIVE_PENDING_LIMIT_MS) {
    throw new Error(
      "本番の未確定配信から23時間以上経過しました。手動確認が必要です"
    );
  }

  return true;
}


// 未確定バッチを同じ送信内容・同じキーで送信する
// 呼び出し元が必ずスクリプトロックを取得する
function sendPendingLiveNewsBatch(pending, env) {

  validatePendingLiveNewsBatch(pending, env.now());

  if (pending.identity !== env.identity()) {
    throw new Error(
      "LINE認証情報または送信先が変更されています。手動確認が必要です"
    );
  }

  // HTTP 200 または受付済み409の場合のみ成功
  if (env.send(pending.message, pending.key) !== true) {
    throw new Error("LINEの受付結果が未確定です");
  }

  for (const entry of pending.entries) {
    env.markDelivered(entry.url);
  }

  // 全記事の配信記録が完了してから削除
  env.properties.deleteProperty(LIVE_PENDING_PROPERTY);

  return pending.entries.length;
}


// 前回の未確定配信を復旧する
// 呼び出し元が必ずスクリプトロックを取得する
function recoverPendingLiveNews(env) {

  const saved = env.properties.getProperty(
    LIVE_PENDING_PROPERTY
  );

  if (saved === null) {
    return 0;
  }

  let pending;

  try {
    pending = JSON.parse(saved);
  } catch (error) {
    throw new Error(
      "本番の未確定配信データが読み込めません。手動確認が必要です"
    );
  }

  return sendPendingLiveNewsBatch(pending, env);
}


// 本番ニュース配信の共通処理
// 呼び出し元が必ずスクリプトロックを取得する
function runLiveNewsDelivery(articles, env) {

  if (
    !Array.isArray(articles) ||
    articles.length < 1 ||
    articles.length > 10
  ) {
    throw new Error("記事件数が正しくありません");
  }

  // Python側の許可フラグを信用せず、GAS側で再判定
  if (!articles.every(validateLiveNewsArticle)) {
    throw new Error(
      "本番ニュースの配信元・記事URL・タイトルが正しくありません"
    );
  }

  env.cleanup();

  // 以前の配信が未確定の場合は、新規配信より先に復旧
  const recovered = recoverPendingLiveNews(env);

  const newArticles = [];
  const seen = new Set();

  let duplicates = 0;

  for (const article of articles) {

    if (
      seen.has(article.url) ||
      env.isDelivered(article.url)
    ) {
      duplicates++;
      continue;
    }

    // 旧方式の未確定送信を検知した場合は停止
    const oldRetryProperty =
      "RETRY_" + createArticleKey(article.url);

    if (env.properties.getProperty(oldRetryProperty)) {
      throw new Error(
        "旧方式の未確定配信があります。手動確認が必要です"
      );
    }

    seen.add(article.url);
    newArticles.push(article);
  }

  if (newArticles.length === 0) {
    return {
      success: true,
      count: articles.length,
      sent: 0,
      duplicates: duplicates,
      recovered: recovered
    };
  }

  const now = env.now();

  const pending = {
    key: env.uuid(),
    created: now,
    identity: env.identity(),
    message: buildLiveNewsMessage(newArticles, now),
    entries: newArticles.map(article => ({
      source_id: article.source_id,
      url: article.url
    }))
  };

  validatePendingLiveNewsBatch(pending, now);

  const pendingJson = JSON.stringify(pending);

  if (Utilities.newBlob(pendingJson).getBytes().length > 9000) {
    throw new Error(
      "配信データが大きすぎます。取得件数を減らしてください"
    );
  }

  // LINE送信より先に未確定データを保存
  env.properties.setProperty(
    LIVE_PENDING_PROPERTY,
    pendingJson
  );

  const sent = sendPendingLiveNewsBatch(pending, env);

  return {
    success: true,
    count: articles.length,
    sent: sent,
    duplicates: duplicates,
    recovered: recovered
  };
}


// 本番ニュース専用の重複防止付き一括配信
function deliverLiveNews(articles) {

  return withLiveNewsLock(() =>
    runLiveNewsDelivery(
      articles,
      createLiveDeliveryEnvironment()
    )
  );
}


// 未確定配信だけを復旧する管理用関数
// 実際にLINE送信する可能性があるため、テスト用ではない
function recoverLiveNews() {

  const recovered = withLiveNewsLock(() =>
    recoverPendingLiveNews(
      createLiveDeliveryEnvironment()
    )
  );

  console.log("本番の未確定配信復旧：" + recovered + "件");

  return {success: true, recovered: recovered};
}


// 本番ニュース配信の単体テスト
// 実際のLINE送信・認証情報取得・保存データ変更なし
function testLiveNewsDelivery() {

  const a = {
    title: "検証用ニュースA",
    source_id: "mynavi",
    url: "https://news.mynavi.jp/article/test-a/"
  };

  const b = {
    title: "検証用ニュースB",
    source_id: "eff",
    url: "https://www.eff.org/deeplinks/test-b"
  };

  const c = {
    title: "検証用ニュースC",
    source_id: "globalvoices",
    url: "https://globalvoices.org/test-c/"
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

  function fakeEnv() {

    const saved = new Map();
    const delivered = new Set();
    const calls = [];

    const env = {
      time: Date.now(),
      failSend: false,
      failSave: false,
      failMark: "",
      currentIdentity: "DELIVERED_" + "a".repeat(64),
      properties: {
        getProperty: key =>
          saved.has(key) ? saved.get(key) : null,

        setProperty: (key, value) => {
          if (env.failSave) {
            throw new Error("保存失敗");
          }
          saved.set(key, value);
        },

        deleteProperty: key => saved.delete(key)
      },

      now: () => env.time,
      uuid: () => Utilities.getUuid(),
      identity: () => env.currentIdentity,
      cleanup: () => 0,
      isDelivered: url => delivered.has(url),

      markDelivered: url => {
        if (env.failMark === url) {
          throw new Error("配信記録失敗");
        }
        delivered.add(url);
      },

      send: (message, key) => {
        // 送信前に未確定情報が存在すること
        assert(saved.has(LIVE_PENDING_PROPERTY));

        calls.push({message: message, key: key});

        if (env.failSend) {
          throw new Error("応答未確定");
        }
        return true;
      },

      delivered: delivered,
      calls: calls,
      saved: saved
    };

    return env;
  }

  const tests = [

    ["正常な一括配信", () => {
      const env = fakeEnv();
      const result = runLiveNewsDelivery([a, b], env);
      assert(result.sent === 2 && result.duplicates === 0);
      assert(result.recovered === 0 && env.calls.length === 1);
      assert(env.calls[0].message.includes(a.url));
      assert(env.calls[0].message.includes(b.url));
      assert(env.calls[0].message.startsWith(LIVE_NEWS_HEADER));
      assert(!env.saved.has(LIVE_PENDING_PROPERTY));
    }],

    ["配信済み記事を除外", () => {
      const env = fakeEnv();
      env.delivered.add(a.url);
      const result = runLiveNewsDelivery([a, b], env);
      assert(result.sent === 1 && result.duplicates === 1);
      assert(!env.calls[0].message.includes(a.url));
      assert(env.delivered.has(b.url));
    }],

    ["同一バッチ内の重複除外", () => {
      const env = fakeEnv();
      const result = runLiveNewsDelivery([a, a], env);
      assert(result.sent === 1 && result.duplicates === 1);
      assert(env.calls.length === 1);
    }],

    ["全記事配信済みの場合は送信しない", () => {
      const env = fakeEnv();
      env.delivered.add(a.url);
      const result = runLiveNewsDelivery([a], env);
      assert(result.sent === 0 && result.duplicates === 1);
      assert(env.calls.length === 0);
    }],

    ["Xの本番配信拒否", () => {
      const env = fakeEnv();
      assert(rejects(() => runLiveNewsDelivery([{
        title: "X投稿",
        source_id: "x",
        url: "https://x.com/example/status/123"
      }], env)));
      assert(env.calls.length === 0);
    }],

    ["不許可URLを含むバッチを拒否", () => {
      const env = fakeEnv();
      assert(rejects(() => runLiveNewsDelivery([
        a, {...b, url: "https://example.invalid/test/b"}
      ], env)));
      assert(env.calls.length === 0 && env.saved.size === 0);
    }],

    ["未確定データ保存失敗時は送信しない", () => {
      const env = fakeEnv();
      env.failSave = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      assert(env.calls.length === 0);
    }],

    ["未確定時は情報を保持し配信済みにしない", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      assert(env.saved.has(LIVE_PENDING_PROPERTY));
      assert(!env.delivered.has(a.url));
    }],

    ["同じ記事を同じキー・内容で復旧", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      env.failSend = false;
      const result = runLiveNewsDelivery([a], env);
      assert(result.recovered === 1 && result.sent === 0);
      assert(result.duplicates === 1 && env.calls.length === 2);
      assert(JSON.stringify(env.calls[0]) ===
             JSON.stringify(env.calls[1]));
      assert(!env.saved.has(LIVE_PENDING_PROPERTY));
    }],

    ["RSS更新後も先に前回分を復旧", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      env.failSend = false;
      const result = runLiveNewsDelivery([b], env);
      assert(result.recovered === 1 && result.sent === 1);
      assert(result.duplicates === 0 && env.calls.length === 3);
      assert(JSON.stringify(env.calls[0]) ===
             JSON.stringify(env.calls[1]));
      assert(env.calls[2].key !== env.calls[0].key);
    }],

    ["一部の配信記録失敗後に復旧", () => {
      const env = fakeEnv();
      env.failMark = b.url;
      assert(rejects(() => runLiveNewsDelivery([a, b], env)));
      assert(env.delivered.has(a.url));
      assert(!env.delivered.has(b.url));
      env.failMark = "";
      assert(recoverPendingLiveNews(env) === 2);
      assert(JSON.stringify(env.calls[0]) ===
             JSON.stringify(env.calls[1]));
      assert(env.delivered.has(b.url));
      assert(!env.saved.has(LIVE_PENDING_PROPERTY));
    }],

    ["23時間経過後の自動再送拒否", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      env.failSend = false;
      env.time += LIVE_PENDING_LIMIT_MS;
      assert(rejects(() => recoverPendingLiveNews(env)));
      assert(env.calls.length === 1);
      assert(env.saved.has(LIVE_PENDING_PROPERTY));
    }],

    ["認証情報や送信先変更時の再送拒否", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      env.failSend = false;
      env.currentIdentity = "DELIVERED_" + "b".repeat(64);
      assert(rejects(() => recoverPendingLiveNews(env)));
      assert(env.calls.length === 1);
    }],

    ["未確定の配信元が不許可の場合は再送拒否", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      env.failSend = false;
      const pending = JSON.parse(env.saved.get(LIVE_PENDING_PROPERTY));
      pending.entries[0].source_id = "x";
      env.saved.set(LIVE_PENDING_PROPERTY, JSON.stringify(pending));
      assert(rejects(() => recoverPendingLiveNews(env)));
      assert(env.calls.length === 1);
    }],

    ["未確定の内容とURL不一致を拒否", () => {
      const env = fakeEnv();
      env.failSend = true;
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      env.failSend = false;
      const pending = JSON.parse(env.saved.get(LIVE_PENDING_PROPERTY));
      pending.entries[0] = {source_id: c.source_id, url: c.url};
      env.saved.set(LIVE_PENDING_PROPERTY, JSON.stringify(pending));
      assert(rejects(() => recoverPendingLiveNews(env)));
      assert(env.calls.length === 1);
    }],

    ["既存テスト用未確定データを変更しない", () => {
      const env = fakeEnv();
      env.saved.set("PENDING_NEWS_BATCH", "既存テスト用");
      runLiveNewsDelivery([a], env);
      assert(env.saved.get("PENDING_NEWS_BATCH") === "既存テスト用");
    }],

    ["旧方式の未確定送信がある場合は拒否", () => {
      const env = fakeEnv();
      env.saved.set("RETRY_" + createArticleKey(a.url), "old");
      assert(rejects(() => runLiveNewsDelivery([a], env)));
      assert(env.calls.length === 0);
    }],

    ["LINE文字数超過を拒否", () => {
      const env = fakeEnv();
      const articles = Array.from({length: 10}, (_, i) => ({
        ...a,
        title: "あ".repeat(1000),
        url: a.url + i
      }));
      assert(rejects(() => runLiveNewsDelivery(articles, env)));
      assert(env.calls.length === 0);
    }],

    ["保存容量超過を拒否", () => {
      const env = fakeEnv();
      const articles = Array.from({length: 5}, (_, i) => ({
        ...a,
        title: "あ".repeat(800),
        url: a.url + i
      }));
      assert(rejects(() => runLiveNewsDelivery(articles, env)));
      assert(env.calls.length === 0 && !env.saved.has(LIVE_PENDING_PROPERTY));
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
    throw new Error("本番ニュース配信テスト失敗");
  }
}


// エラー通知
function notifyDeliveryError(message) {

  try {

    const text = [
      "⚠️ News Collector",
      "ニュース配信エラー",
      "",
      "発生日時：" + Utilities.formatDate(
        new Date(),
        "Asia/Tokyo",
        "yyyy/MM/dd HH:mm:ss"
      ),
      "",
      "エラー内容：" + message,
      "",
      "設定・接続状況をご確認ください。"
    ].join("\n");

    return sendLineMessage(text);

  } catch (error) {

    console.log("LINEエラー通知に失敗しました。");

    return false;
  }
}


// LINE接続テスト
function testCloudLineDelivery() {

  const message = [
    "【テスト配信・架空ニュース】",
    "",
    "📰 GASからのLINE接続テスト",
    "クラウド配信の接続確認です。"
  ].join("\n");

  const success = sendLineMessage(message);

  console.log(
    success ? "LINE送信成功" : "LINE送信失敗"
  );
}


// 一括配信・重複防止テスト
function testDuplicateDelivery() {

  const testId = Utilities.getUuid();

  const articles = [];

  for (let number = 1; number <= 3; number++) {

    articles.push({
      title: "一括配信テスト " + number,
      url:
        "https://example.invalid/test/" +
        testId + "-" + number
    });
  }

  console.log("【1回目】");

  console.log(JSON.stringify(
    deliverTestNews(articles)
  ));

  console.log("【2回目】");

  console.log(JSON.stringify(
    deliverTestNews(articles)
  ));
}


// 未確定配信の安全性テスト
// LINE送信・実際の保存データ変更なし
function testPendingNewsRecovery() {

  const now = Date.now();

  const a = "https://example.invalid/test/recovery-a";
  const b = "https://example.invalid/test/recovery-b";
  const c = "https://example.invalid/test/recovery-c";
  const d = "https://example.invalid/test/recovery-d";

  const pending = {
    key: Utilities.getUuid(),
    created: now - 1000,
    message: "【テスト配信・架空ニュース】\n復旧テスト",
    urls: [a, b]
  };

  const deliveredCheck = url => url === d;

  const makeArticles = urls =>
    urls.map(url => ({
      title: "架空ニュース",
      url: url
    }));

  const tests = [

    {
      name: "正常な未確定配信データ",
      run: () => validatePendingNewsBatch(
        pending, now
      ),
      expected: true
    },

    {
      name: "同じ記事の再実行",
      run: () => validatePendingNewsRequest(
        makeArticles([a, b]),
        pending,
        deliveredCheck
      ),
      expected: true
    },

    {
      name: "記事の順番変更",
      run: () => validatePendingNewsRequest(
        makeArticles([b, a]),
        pending,
        deliveredCheck
      ),
      expected: true
    },

    {
      name: "配信済み記事を含む再実行",
      run: () => validatePendingNewsRequest(
        makeArticles([a, b, d]),
        pending,
        deliveredCheck
      ),
      expected: true
    },

    {
      name: "同一記事の重複",
      run: () => validatePendingNewsRequest(
        makeArticles([a, b, a]),
        pending,
        deliveredCheck
      ),
      expected: true
    },

    {
      name: "未配信の別記事追加を拒否",
      run: () => validatePendingNewsRequest(
        makeArticles([a, b, c]),
        pending,
        deliveredCheck
      ),
      expected: false
    },

    {
      name: "未確定記事の不足を拒否",
      run: () => validatePendingNewsRequest(
        makeArticles([a]),
        pending,
        deliveredCheck
      ),
      expected: false
    },

    {
      name: "23時間経過後の再送を拒否",
      run: () => validatePendingNewsBatch(
        {
          ...pending,
          created: now - 23 * 60 * 60 * 1000
        },
        now
      ),
      expected: false
    },

    {
      name: "本番URLを含む未確定データを拒否",
      run: () => validatePendingNewsBatch(
        {
          ...pending,
          urls: ["https://example.com/news"]
        },
        now
      ),
      expected: false
    },

    {
      name: "不正なリトライキーを拒否",
      run: () => validatePendingNewsBatch(
        {
          ...pending,
          key: ""
        },
        now
      ),
      expected: false
    },

    {
      name: "重複した未確定URLを拒否",
      run: () => validatePendingNewsBatch(
        {
          ...pending,
          urls: [a, a]
        },
        now
      ),
      expected: false
    },

    {
      name: "未来の送信日時を拒否",
      run: () => validatePendingNewsBatch(
        {
          ...pending,
          created: now + 1000
        },
        now
      ),
      expected: false
    }

  ];

  let passed = 0;

  for (const test of tests) {

    let actual = false;

    try {

      actual = test.run() === true;

    } catch (error) {

      actual = false;
    }

    if (actual === test.expected) {

      passed++;
      console.log("成功：" + test.name);

    } else {

      console.log("失敗：" + test.name);
    }
  }

  console.log("====================");
  console.log("成功件数：" + passed);
  console.log("失敗件数：" + (tests.length - passed));
  console.log("合計：" + passed + " / " + tests.length);
  console.log("====================");

  if (passed !== tests.length) {
    throw new Error("未確定配信テスト失敗");
  }
}
