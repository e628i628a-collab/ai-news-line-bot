// 配信済み情報の保存期間：7日間
const DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DELIVERY_PREFIX = "DELIVERED_";


// URLから記事識別キーを作成
function createArticleKey(url) {

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    url,
    Utilities.Charset.UTF_8
  );

  return DELIVERY_PREFIX + digest.map(function(byte) {
    return ("0" + (byte & 255).toString(16)).slice(-2);
  }).join("");
}


// 7日間を経過した配信済み情報を削除
function cleanupDeliveredNews() {

  const properties = PropertiesService.getScriptProperties();
  const saved = properties.getProperties();
  const now = Date.now();

  let deleted = 0;

  Object.keys(saved).forEach(function(key) {

    if (!key.startsWith(DELIVERY_PREFIX)) {
      return;
    }

    const timestamp = Number(saved[key]);

    if (
      !Number.isFinite(timestamp) ||
      now - timestamp >= DELIVERY_RETENTION_MS
    ) {
      properties.deleteProperty(key);
      deleted++;
    }
  });

  return deleted;
}


// 配信済みか確認
function isNewsDelivered(url) {

  const properties = PropertiesService.getScriptProperties();

  const timestamp = Number(
    properties.getProperty(createArticleKey(url))
  );

  return (
    timestamp > 0 &&
    Date.now() - timestamp < DELIVERY_RETENTION_MS
  );
}


// LINE送信成功後に配信済みとして記録
function markNewsDelivered(url) {

  PropertiesService
    .getScriptProperties()
    .setProperty(
      createArticleKey(url),
      String(Date.now())
    );
}


// 重複防止機能の単体テスト
function testDeliveryControl() {

  const url =
    "https://example.invalid/test/" + Utilities.getUuid();

  const properties = PropertiesService.getScriptProperties();
  const key = createArticleKey(url);

  try {

    console.log(
      "未配信確認：" +
      (!isNewsDelivered(url) ? "成功" : "失敗")
    );

    markNewsDelivered(url);

    console.log(
      "配信済み確認：" +
      (isNewsDelivered(url) ? "成功" : "失敗")
    );

    properties.setProperty(
      key,
      String(Date.now() - DELIVERY_RETENTION_MS - 1000)
    );

    console.log(
      "保存期限確認：" +
      (!isNewsDelivered(url) ? "成功" : "失敗")
    );

    cleanupDeliveredNews();

    console.log(
      "期限切れ削除：" +
      (properties.getProperty(key) === null ? "成功" : "失敗")
    );

  } finally {

    properties.deleteProperty(key);
  }
}