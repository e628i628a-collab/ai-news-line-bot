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
    typeof article.url === "string" &&
    article.url.length <= 2048 &&
    /^https:\/\/example\.invalid\/test\/[a-zA-Z0-9_-]+$/
      .test(article.url)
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

      if (
        Date.now() - pending.created >=
        23 * 60 * 60 * 1000
      ) {
        throw new Error(
          "前回の送信結果が未確定です。手動確認が必要です"
        );
      }

      const requestedUrls = new Set(
        articles.map(article => article.url)
      );

      if (!pending.urls.every(
        url => requestedUrls.has(url)
      )) {
        throw new Error(
          "前回と同じ記事を指定して再実行してください"
        );
      }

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