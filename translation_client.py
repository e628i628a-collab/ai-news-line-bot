import json
import urllib.request

from urllib.parse import urlparse
from credential_store import load_credentials


# ニュースタイトル翻訳
def translate_title(title, enabled=True, language="en"):

    if not title:
        return ""

    # 翻訳OFF・日本語の場合は原文を返す
    if not enabled or language == "ja":
        return title

    try:

        credentials = load_credentials()

        gas_url = credentials.get("gas_url", "")
        gas_token = credentials.get("gas_token", "")

        if not gas_url or not gas_token:
            print("GAS認証情報が未登録です。")
            return title

        # 接続先URLの確認
        parsed = urlparse(gas_url)

        if (
            parsed.scheme != "https"
            or parsed.netloc != "script.google.com"
            or not parsed.path.endswith("/exec")
        ):
            print("GAS URLが正しくありません。")
            return title

        payload = {
            "action": "translate",
            "token": gas_token,
            "title": title,
            "enabled": enabled,
            "language": language,
        }

        request = urllib.request.Request(
            gas_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json"
            },
            method="POST",
        )

        with urllib.request.urlopen(
            request, timeout=30
        ) as response:

            result = json.loads(
                response.read().decode("utf-8")
            )

        if result.get("success"):

            translated = result.get("title")

            if isinstance(translated, str) and translated:
                return translated

        print("GAS翻訳処理に失敗しました。")
        return title

    except Exception:

        print("GAS翻訳接続エラー：原文を使用します。")
        return title


# 単体テスト
if __name__ == "__main__":

    title = "Artificial Intelligence and the Future of Work"

    print("【翻訳ON】")
    print(translate_title(title, True, "en"))

    print("\n【翻訳OFF】")
    print(translate_title(title, False, "en"))

    print("\n【日本語ニュース】")
    print(translate_title("最新のAI技術", True, "ja"))