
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
