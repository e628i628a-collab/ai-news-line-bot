
const X_ACCOUNTS_KEY = "NEWS_X_ACCOUNTS";
const X_LIVE_ENABLED = false;


// アカウント設定の検証
function validateXAccounts(accounts) {

  if (!accounts || typeof accounts !== "object" ||
      Array.isArray(accounts)) {
    throw new Error("Xアカウント設定が不正です");
  }

  const entries = Object.entries(accounts);

  if (entries.length > 30) {
    throw new Error("カテゴリー数が上限を超えています");
  }

  for (const [category, usernames] of entries) {

    if (!category || category.length > 100 ||
        !Array.isArray(usernames) ||
        usernames.length > 30) {
      throw new Error("Xアカウント設定が不正です");
    }

    for (const username of usernames) {

      if (typeof username !== "string" ||
          !/^[A-Za-z0-9_]{1,15}$/.test(username)) {
        throw new Error("Xユーザー名が不正です");
      }
    }
  }

  const size = Utilities.newBlob(
    JSON.stringify(accounts)
  ).getBytes().length;

  if (size > 8000) {
    throw new Error("Xアカウント設定が大きすぎます");
  }

  return true;
}


// アカウント設定の保存
function saveXAccounts(accounts) {

  validateXAccounts(accounts);

  PropertiesService.getScriptProperties()
    .setProperty(
      X_ACCOUNTS_KEY,
      JSON.stringify(accounts)
    );

  return accounts;
}


// カテゴリー別アカウント取得
function loadXAccounts(category) {

  const raw = PropertiesService.getScriptProperties()
    .getProperty(X_ACCOUNTS_KEY);

  const accounts = raw ? JSON.parse(raw) : {};

  validateXAccounts(accounts);

  const selected = category === "すべて"
    ? Object.values(accounts).flat()
    : (
        Object.prototype.hasOwnProperty.call(
          accounts, category
        ) ? accounts[category] : []
      );

  // 大文字・小文字を区別せず重複除外
  const unique = new Map();

  for (const username of selected) {

    const key = username.toLowerCase();

    if (!unique.has(key)) {
      unique.set(key, username);
    }
  }

  return [...unique.values()];
}


// 人気度の計算
function calculateXScore(metrics) {

  return (
    (metrics.like_count || 0)
    + (metrics.retweet_count || 0) * 2
    + (metrics.reply_count || 0)
    + (metrics.quote_count || 0) * 2
  );
}


// 人気順・キーワード・重複除外
function rankXPosts(posts, keyword, limit) {

  if (!Number.isInteger(limit) ||
      limit < 1 || limit > 10) {
    throw new Error("取得件数が不正です");
  }

  const search = String(keyword || "").toLowerCase();
  const seen = new Set();
  const results = [];

  for (const post of posts) {

    if (!post.text.toLowerCase().includes(search)) {
      continue;
    }

    if (seen.has(post.id)) {
      continue;
    }

    seen.add(post.id);

    results.push({
      ...post,
      score: calculateXScore(post.public_metrics || {})
    });
  }

  results.sort((a, b) => b.score - a.score);

  return results.slice(0, limit);
}


// 前日の日付を取得
function getXPreviousDateKey(dateKey) {

  if (!/^\d{8}$/.test(dateKey)) {
    throw new Error("日付が不正です");
  }

  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(4, 6));
  const day = Number(dateKey.slice(6, 8));

  const date = new Date(
    Date.UTC(year, month - 1, day)
  );

  if (
    Utilities.formatDate(
      date, "UTC", "yyyyMMdd"
    ) !== dateKey
  ) {
    throw new Error("日付が不正です");
  }

  date.setUTCDate(date.getUTCDate() - 1);

  return Utilities.formatDate(
    date,
    "UTC",
    "yyyyMMdd"
  );
}


// ローカル・クラウド共通の架空投稿ID
function createXTestPostId(
  postDateKey,
  username,
  number
) {

  return (
    "x-" + postDateKey + "-" +
    username.toLowerCase() + "-" + number
  );
}


// 架空のX投稿を生成
function createXTestPosts(category, dateKey) {

  const previousDateKey =
    getXPreviousDateKey(dateKey);

  let accounts = loadXAccounts(category);

  if (accounts.length === 0) {
    accounts = ["sample_account"];
  }

  const posts = [];

  accounts.forEach(function(username) {

    // カテゴリーや登録順に依存しない人気度
    const accountWeight = Array.from(
      username.toLowerCase()
    ).reduce(
      (total, character) =>
        total + character.charCodeAt(0),
      0
    );

    for (let number = 1; number <= 10; number++) {

      const id = createXTestPostId(
        previousDateKey,
        username,
        number
      );

      posts.push({
        id: id,
        username: username,
        text:
          "架空のX投稿 " +
          username + " AI ニュース " + number,
        url: "https://example.invalid/test/" + id,
        published_at:
          previousDateKey.slice(0, 4) + "-" +
          previousDateKey.slice(4, 6) + "-" +
          previousDateKey.slice(6, 8),
        language: "ja",
        public_metrics: {
          like_count: accountWeight * number,
          retweet_count: number * 10,
          reply_count: number * 5,
          quote_count: number * 2
        }
      });
    }
  });

  return posts;
}


// X自動テスト配信用の記事作成
function collectXTestNews(settings, dateKey) {

  const posts = createXTestPosts(
    settings.category,
    dateKey
  );

  const ranked = rankXPosts(
    posts,
    settings.keyword,
    settings.count
  );

  return ranked.map(function(post) {

    return {
      title: post.text + " (" + post.score + " points)",
      url: post.url
    };
  });
}


// 単体テスト（LINE送信なし）
function testXCollector() {

  const posts = [
    {
      id: "1",
      text: "AI Sample A",
      public_metrics: {like_count: 100}
    },
    {
      id: "2",
      text: "AI Sample B",
      public_metrics: {like_count: 300}
    },
    {
      id: "3",
      text: "Sample C",
      public_metrics: {like_count: 500}
    }
  ];

  const ranked = rankXPosts(posts, "AI", 2);

  if (ranked.length !== 2 ||
      ranked[0].id !== "2" ||
      ranked[1].id !== "1") {
    throw new Error("人気順テスト失敗");
  }

  if (rankXPosts(posts, "AI", 1).length !== 1) {
    throw new Error("件数制限テスト失敗");
  }

  if (rankXPosts(posts, "NO_MATCH", 3).length !== 0) {
    throw new Error("キーワードテスト失敗");
  }

  if (rankXPosts([posts[0], posts[0]], "", 3).length !== 1) {
    throw new Error("重複除外テスト失敗");
  }

  Logger.log("X取得テスト：4 / 4 成功");
}


// 共通投稿IDテスト
// LINE送信・外部API接続なし
function testXPostIdentity() {

  let passed = 0;

  const dateKey = "20990101";

  const previousDateKey =
    getXPreviousDateKey(dateKey);

  const expected = "x-20981231-openai-1";

  // 1. 前日の日付
  if (previousDateKey !== "20981231") {
    throw new Error("前日日付テスト失敗");
  }

  passed++;
  console.log("成功：前日の日付");

  // 2. 共通投稿ID
  if (
    createXTestPostId(
      previousDateKey, "OpenAI", 1
    ) !== expected
  ) {
    throw new Error("共通投稿IDテスト失敗");
  }

  passed++;
  console.log("成功：共通投稿ID");

  // 3. 大文字・小文字の統一
  if (
    createXTestPostId(
      previousDateKey, "OPENAI", 1
    ) !== expected
  ) {
    throw new Error("ユーザー名統一テスト失敗");
  }

  passed++;
  console.log("成功：ユーザー名の統一");

  // 4. アカウント別ID
  if (
    createXTestPostId(
      previousDateKey, "GoogleDeepMind", 1
    ) === expected
  ) {
    throw new Error("アカウント別識別テスト失敗");
  }

  passed++;
  console.log("成功：アカウント別識別");

  // 5. 日付別ID
  if (
    createXTestPostId(
      dateKey, "OpenAI", 1
    ) === expected
  ) {
    throw new Error("日付別識別テスト失敗");
  }

  passed++;
  console.log("成功：日付別識別");

  // 6. カテゴリー間の投稿統一
  const itPosts = createXTestPosts("IT", dateKey);

  const allPosts = createXTestPosts(
    "すべて", dateKey
  );

  const allById = new Map(
    allPosts.map(post => [post.id, post])
  );

  if (!itPosts.every(post => {

    const other = allById.get(post.id);

    return (
      other &&
      post.url === other.url &&
      post.text === other.text &&
      JSON.stringify(post.public_metrics) ===
        JSON.stringify(other.public_metrics)
    );

  })) {
    throw new Error("カテゴリー間統一テスト失敗");
  }

  passed++;
  console.log("成功：カテゴリー間の投稿統一");

  // 7. 人気順
  const ranked = rankXPosts(
    itPosts, "AI", 3
  );

  if (
    ranked.length !== 3 ||
    !ranked.every((post, index) =>
      index === 0 ||
      ranked[index - 1].score >= post.score
    )
  ) {
    throw new Error("人気順テスト失敗");
  }

  passed++;
  console.log("成功：人気順");

  // 8. 重複除外
  if (
    rankXPosts(
      [itPosts[0], itPosts[0]], "", 3
    ).length !== 1
  ) {
    throw new Error("重複除外テスト失敗");
  }

  passed++;
  console.log("成功：重複除外");

  // 9. 該当投稿なし
  if (
    rankXPosts(
      itPosts, "NO_MATCH_987654321", 3
    ).length !== 0
  ) {
    throw new Error("該当投稿なしテスト失敗");
  }

  passed++;
  console.log("成功：該当投稿なし");

  // 10. 本番取得制限
  if (X_LIVE_ENABLED !== false) {
    throw new Error("本番取得制限テスト失敗");
  }

  passed++;
  console.log("成功：本番取得無効設定");

  console.log("====================");
  console.log("成功件数：" + passed);
  console.log("失敗件数：" + (10 - passed));
  console.log("合計：" + passed + " / 10");
  console.log("====================");
}

function testXCloudDelivery() {

  const settings = loadScheduleSettings();

  if (
    settings.source !== "x" ||
    settings.category !== "IT" ||
    settings.keyword !== "AI" ||
    settings.count !== 3 ||
    settings.auto !== false
  ) {
    throw new Error("テスト設定を確認してください");
  }

  const dateKey = Utilities.formatDate(
    new Date(),
    "Asia/Tokyo",
    "yyyyMMdd"
  );

  const articles = collectXTestNews(
    settings,
    dateKey
  );

  const result = deliverTestNews(articles);

  console.log(JSON.stringify(result));

  if (
    result.success !== true ||
    result.count !== 3 ||
    result.sent !== 0 ||
    result.duplicates !== 3
  ) {
    throw new Error("重複防止テスト失敗");
  }

  console.log("ローカル・クラウド間の重複防止：成功");
}