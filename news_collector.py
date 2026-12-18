import re
import urllib.request
import xml.etree.ElementTree as ET

from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urlparse


JST = timezone(timedelta(hours=9))
BASE = "https://news.mynavi.jp/rss/"


# ニュース取得先一覧
RSS_SOURCES = {
    "mynavi": {
        "name": "マイナビニュース",
        "language": "ja",
        "delivery_allowed": True,
        "delivery_hosts": ["news.mynavi.jp"],
        "categories": {
            "総合": BASE + "index",
            "エンタメ": BASE + "entertainment/entertainment",
            "スポーツ": BASE + "entertainment/entertainment/sports",
            "経済": BASE + "kurashi/life/investment",
            "ネット": BASE + "digital/pc/internet",
            "IT": BASE + "techplus/enterprise",
            "テクノロジー": BASE + "techplus/technology",
            "科学": BASE + "techplus/technology/science",
            "美容": BASE + "kurashi/life/beauty",
            "暮らし": BASE + "kurashi/life/residence",
            "健康": BASE + "kurashi/life/health",
            "グルメ": BASE + "kurashi/life/gourmet",
            "お出かけ": BASE + "kurashi/life/leisure",
            "カルチャー": BASE + "entertainment/entertainment/book",
            "アニメ": BASE + "entertainment/hobby/animation",
            "ゲーム": BASE + "entertainment/hobby/game",
            "地域": BASE + "kurashi/local_ict",
            "就職・仕事": BASE + "kurashi/jobhunting",
            "家電": BASE + "digital/kaden",
        },
    },

    "allabout": {
        "name": "All About",
        "language": "ja",
        "delivery_allowed": True,
        "delivery_hosts": ["news.allabout.co.jp"],
        "categories": {
            "総合": "https://news.allabout.co.jp/rss/all_latest/",
        },
    },

    "eff": {
        "name": "EFF",
        "language": "en",
        "delivery_allowed": True,
        "delivery_hosts": ["www.eff.org", "eff.org"],
        "categories": {
            "IT": "https://www.eff.org/rss/updates.xml",
        },
    },

    "globalvoices": {
        "name": "Global Voices",
        "language": "en",
        "delivery_allowed": True,
        "delivery_hosts": ["globalvoices.org", "www.globalvoices.org"],
        "categories": {
            "海外": "https://globalvoices.org/feed/",
        },
    },
}


# 配信元の本番配信許可を確認
# XはRSS_SOURCESに存在しないため本番配信不許可
def is_live_source_allowed(source_id):

    if not isinstance(source_id, str):
        return False

    source = RSS_SOURCES.get(source_id)

    return bool(
        source and source.get("delivery_allowed") is True
    )


# GAS側の配信許可判定と同じ条件でURLを確認
def is_allowed_live_news_url(source_id, url):

    if not is_live_source_allowed(source_id):
        return False

    if not isinstance(url, str):
        return False

    try:
        if len(url.encode("utf-16-le")) // 2 > 2048:
            return False
    except UnicodeEncodeError:
        return False

    if re.search(r"[\s\\\x00-\x1f\x7f]", url):
        return False

    match = re.fullmatch(
        r"https://([a-zA-Z0-9.-]+)/[^#]+",
        url
    )

    if not match:
        return False

    host = match.group(1).lower()

    return host in RSS_SOURCES[source_id]["delivery_hosts"]


# 公開日時を日本時間に変換
def convert_to_jst(value):

    if not value:
        return None

    try:
        dt = datetime.fromisoformat(
            value.replace("Z", "+00:00")
        )
    except ValueError:
        try:
            dt = parsedate_to_datetime(value)
        except (ValueError, TypeError, OverflowError):
            return None

    if dt.tzinfo is None:
        return None

    return dt.astimezone(JST)


# カテゴリー一覧
def get_categories():

    categories = {"すべて"}

    for source in RSS_SOURCES.values():
        categories.update(source["categories"])

    return ["すべて"] + sorted(
        categories - {"すべて"}
    )


# カテゴリーに対応する取得先一覧
def get_sources(category="すべて"):

    sources = [
        {
            "id": source_id,
            "name": source["name"],
        }
        for source_id, source in RSS_SOURCES.items()
        if (
            category == "すべて"
            or category in source["categories"]
        )
    ]

    if category in get_categories():
        sources.append({
            "id": "x",
            "name": "X（人気投稿）",
        })

    return sources


# ニュース取得
def collect_news(
    source_id,
    category,
    keyword="",
    limit=3,
):

    if source_id not in RSS_SOURCES:
        raise ValueError("未対応の取得先です。")

    source = RSS_SOURCES[source_id]

    if category == "すべて":
        category = next(iter(source["categories"]))

    if category not in source["categories"]:
        raise ValueError("未対応のカテゴリーです。")

    try:
        limit = int(limit)
    except (ValueError, TypeError):
        raise ValueError("取得件数が正しくありません。")

    if not 1 <= limit <= 10:
        raise ValueError("取得件数は1～10件です。")

    keyword = str(keyword or "").strip().casefold()
    rss_url = source["categories"][category]

    request = urllib.request.Request(
        rss_url,
        headers={"User-Agent": "Mozilla/5.0"}
    )

    with urllib.request.urlopen(
        request, timeout=15
    ) as response:
        data = response.read()

    root = ET.fromstring(data)

    for element in root.iter():
        element.tag = element.tag.split("}")[-1]

    items = root.findall(".//item")

    if not items:
        items = root.findall(".//entry")

    results = []
    seen_urls = set()

    for item in items:

        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()

        if not link:
            for element in item.findall("link"):
                if element.get("rel", "alternate") == "alternate":
                    link = element.get("href", "")
                    if link:
                        break

        published = (
            item.findtext("pubDate")
            or item.findtext("date")
            or item.findtext("published")
            or item.findtext("updated")
        )

        dt = convert_to_jst(published)

        if not title or not link or dt is None:
            continue

        if urlparse(link).scheme not in ("http", "https"):
            continue

        if keyword and keyword not in title.casefold():
            continue

        if link in seen_urls:
            continue

        seen_urls.add(link)

        author = (
            item.findtext("creator")
            or item.findtext("author/name")
            or item.findtext("author")
            or ""
        ).strip()

        results.append({
            "title": title,
            "url": link,
            "published_at": dt.strftime("%Y/%m/%d %H:%M"),
            "published_iso": dt.isoformat(),
            "source": source["name"],
            "source_id": source_id,
            "category": category,
            "language": source["language"],
            "author": author,
            "delivery_allowed": is_allowed_live_news_url(
                source_id, link
            ),
        })

    results.sort(
        key=lambda item: item["published_iso"],
        reverse=True,
    )

    return results[:limit]


# 本番配信許可の単体テスト
# 外部API接続・LINE送信なし
def test_live_news_permission():

    cases = [
        ("マイナビ許可", "mynavi",
         "https://news.mynavi.jp/article/test/", True),
        ("All About許可", "allabout",
         "https://news.allabout.co.jp/articles/test/", True),
        ("EFF許可", "eff",
         "https://www.eff.org/deeplinks/test", True),
        ("Global Voices許可", "globalvoices",
         "https://globalvoices.org/test/", True),
        ("X配信禁止", "x",
         "https://x.com/test/status/123", False),
        ("未登録配信元拒否", "unknown",
         "https://news.mynavi.jp/article/test/", False),
        ("異なる配信元拒否", "mynavi",
         "https://www.eff.org/test", False),
        ("偽装ドメイン拒否", "mynavi",
         "https://news.mynavi.jp.example.com/test", False),
        ("HTTP拒否", "mynavi",
         "http://news.mynavi.jp/article/test/", False),
        ("架空ニュース拒否", "mynavi",
         "https://example.invalid/test/sample", False),
        ("認証情報付きURL拒否", "mynavi",
         "https://user@news.mynavi.jp/article/test/", False),
        ("ポート指定URL拒否", "mynavi",
         "https://news.mynavi.jp:443/article/test/", False),
        ("フラグメント付きURL拒否", "mynavi",
         "https://news.mynavi.jp/article/test/#part", False),
        ("空白入りURL拒否", "mynavi",
         "https://news.mynavi.jp/article/test /", False),
        ("HTTPS・クエリ付きURL許可", "mynavi",
         "https://news.mynavi.jp/article/test/?a=1", True),
    ]

    passed = 0

    for name, source_id, url, expected in cases:

        actual = is_allowed_live_news_url(source_id, url)

        if actual == expected:
            passed += 1
            print("成功：" + name)
        else:
            print("失敗：" + name)

    print("====================")
    print(f"成功件数：{passed}")
    print(f"失敗件数：{len(cases) - passed}")
    print(f"合計：{passed} / {len(cases)}")
    print("====================")

    if passed != len(cases):
        raise AssertionError("配信許可判定テスト失敗")


# 単体テスト
if __name__ == "__main__":

    try:
        news = collect_news(
            source_id="mynavi",
            category="総合",
            keyword="",
            limit=3,
        )

        print(f"取得件数：{len(news)}件")

        for i, article in enumerate(news, start=1):

            print(f"\n【ニュース {i}】")
            print("タイトル：", article["title"])
            print("URL：", article["url"])
            print("公開日時：", article["published_at"])

    except Exception as e:
        print("取得エラー：", e)
