import urllib.request
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

SOURCES = {
    "マイナビニュース":
        "https://news.mynavi.jp/top/notice/rss/",
    "All About":
        "https://rss.allabout.co.jp/",
}


class RSSLinkParser(HTMLParser):

    def __init__(self, base_url):
        super().__init__()
        self.base_url = base_url
        self.links = []
        self.href = None
        self.label = ""

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.href = dict(attrs).get("href")
            self.label = ""

    def handle_data(self, data):
        if self.href:
            self.label += data

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            url = urljoin(self.base_url, self.href)
            path = urlparse(url).path.lower()

            if (
                "/rss/" in path
                or "/feed/" in path
                or path.endswith((".rdf", ".xml", ".rss"))
            ):
                label = self.label.strip() or "名称なし"
                self.links.append((label, url))

            self.href = None
            self.label = ""


for site_name, page_url in SOURCES.items():

    print("\n" + "=" * 50)
    print(f"取得先：{site_name}")
    print("=" * 50)

    try:
        request = urllib.request.Request(
            page_url,
            headers={"User-Agent": "Mozilla/5.0"}
        )

        with urllib.request.urlopen(
            request, timeout=15
        ) as response:
            encoding = (
                response.headers.get_content_charset()
                or "utf-8"
            )
            html = response.read().decode(
                encoding, errors="replace"
            )

        parser = RSSLinkParser(page_url)
        parser.feed(html)

        links = list(dict.fromkeys(parser.links))

        for label, url in links:
            print(f"{label}：{url}")

        print(f"\nRSS候補URL：{len(links)}件")

    except Exception as e:
        print("取得エラー：", e)

print("\nURL調査終了")