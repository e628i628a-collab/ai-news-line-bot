import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

BASE = "https://news.mynavi.jp/rss/"

RSS_SOURCES = {
    "マイナビ・総合": BASE + "index",
    "マイナビ・エンタメ": BASE + "entertainment/entertainment",
    "マイナビ・スポーツ": BASE + "entertainment/entertainment/sports",
    "マイナビ・経済": BASE + "kurashi/life/investment",
    "マイナビ・ネット": BASE + "digital/pc/internet",
    "マイナビ・IT": BASE + "techplus/enterprise",
    "マイナビ・テクノロジー": BASE + "techplus/technology",
    "マイナビ・科学": BASE + "techplus/technology/science",
    "マイナビ・美容": BASE + "kurashi/life/beauty",
    "マイナビ・暮らし": BASE + "kurashi/life/residence",
    "マイナビ・健康": BASE + "kurashi/life/health",
    "マイナビ・グルメ": BASE + "kurashi/life/gourmet",
    "マイナビ・お出かけ": BASE + "kurashi/life/leisure",
    "マイナビ・カルチャー": BASE + "entertainment/entertainment/book",
    "マイナビ・アニメ": BASE + "entertainment/hobby/animation",
    "マイナビ・ゲーム": BASE + "entertainment/hobby/game",
    "マイナビ・地域": BASE + "kurashi/local_ict",
    "マイナビ・就職": BASE + "kurashi/jobhunting",
    "マイナビ・家電": BASE + "digital/kaden",
    "All About・総合": "https://news.allabout.co.jp/rss/all_latest/",
    "EFF・IT": "https://www.eff.org/rss/updates.xml",
    "Global Voices・海外": "https://globalvoices.org/feed/",
}


def test_rss(source):
    name, url = source

    try:
        request = urllib.request.Request(
            url,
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

        if not items:
            return name, False, "ニュース0件"

        valid_count = 0

        for item in items:
            title = item.findtext("title")
            link = item.findtext("link")

            if not link:
                link_element = item.find("link")

                if link_element is not None:
                    link = link_element.get("href")

            published = (
                item.findtext("pubDate")
                or item.findtext("date")
                or item.findtext("published")
                or item.findtext("updated")
            )

            if title and link and published:
                valid_count += 1

        if valid_count == 0:
            return name, False, "必要項目の取得失敗"

        return name, True, f"{valid_count}件取得"

    except Exception as e:
        return name, False, str(e)


print("=" * 50)
print("カテゴリー別RSS一括接続テスト")
print("=" * 50)

success_count = 0

with ThreadPoolExecutor(max_workers=2) as executor:

    results = executor.map(
        test_rss, RSS_SOURCES.items()
    )

    for name, success, message in results:

        if success:
            success_count += 1
            print(f"【成功】{name}：{message}")
        else:
            print(f"【失敗】{name}：{message}")

total = len(RSS_SOURCES)

print("\n" + "=" * 50)
print("テスト結果")
print(f"成功：{success_count}/{total}")
print(f"失敗：{total - success_count}/{total}")
print(f"成功率：{success_count / total * 100:.1f}%")
print("=" * 50)