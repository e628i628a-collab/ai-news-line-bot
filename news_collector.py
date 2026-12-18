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
        "delivery_allowed": False,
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
        "delivery_allowed": False,
        "categories": {
            "総合": "https://news.allabout.co.jp/rss/all_latest/",
        },
    },

    "eff": {
        "name": "EFF",
        "language": "en",
        "delivery_allowed": False,
        "categories": {
            "IT": "https://www.eff.org/rss/updates.xml",
        },
    },

    "globalvoices": {
        "name": "Global Voices",
        "language": "en",
        "delivery_allowed": False,
        "categories": {
            "海外": "https://globalvoices.org/feed/",
        },
    },
}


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
            "delivery_allowed": source["delivery_allowed"],
        })

    results.sort(
        key=lambda item: item["published_iso"],
        reverse=True,
    )

    return results[:limit]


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