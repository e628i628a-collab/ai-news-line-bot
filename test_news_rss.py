import urllib.request
import xml.etree.ElementTree as ET

RSS_URL = "https://news.mynavi.jp/rss/index"

try:
    request = urllib.request.Request(
        RSS_URL,
        headers={"User-Agent": "Mozilla/5.0"}
    )

    with urllib.request.urlopen(request, timeout=15) as response:
        data = response.read()

    root = ET.fromstring(data)

    for element in root.iter():
        element.tag = element.tag.split("}")[-1]

    items = root.findall(".//item")

    print("XML形式：", root.tag)
    print(f"取得件数：{len(items)}件")

    if items:
        print("RSS取得成功！")

        for i, item in enumerate(items[:3], start=1):
            print(f"\n【ニュース {i}】")
            print("タイトル：", item.findtext("title"))
            print("URL：", item.findtext("link"))
            print("公開日時：",
                  item.findtext("pubDate")
                  or item.findtext("date"))
    else:
        print("ニュースを取得できませんでした。")

except Exception as e:
    print("取得エラー：", e)