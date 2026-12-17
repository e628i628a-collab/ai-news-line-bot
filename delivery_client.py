import json
import re
import urllib.request

from credential_store import load_credentials


# GASとの共通接続処理
def request_delivery_control(action, **params):

    credentials = load_credentials()

    gas_url = credentials.get("gas_url", "")
    gas_token = credentials.get("gas_token", "")

    if not gas_url or not gas_token:
        raise RuntimeError("GAS認証情報が未登録です")

    if not re.fullmatch(
        r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec",
        gas_url
    ):
        raise RuntimeError("GAS URLが正しくありません")

    payload = {
        **params,
        "action": action,
        "token": gas_token,
    }

    request = urllib.request.Request(
        gas_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json"
        },
        method="POST",
    )

    try:

        with urllib.request.urlopen(
            request, timeout=120
        ) as response:

            result = json.loads(
                response.read().decode("utf-8")
            )

    except Exception:

        raise RuntimeError(
            "GAS配信管理との接続に失敗しました"
        ) from None

    if not isinstance(result, dict) or result.get("success") is not True:
        raise RuntimeError("GAS配信管理処理に失敗しました")

    return result


# 配信済みURLの確認
def check_delivered_news(urls):

    result = request_delivery_control(
        "check_delivery",
        urls=urls
    )

    delivered = result.get("delivered")

    if (
        not isinstance(delivered, list)
        or not all(
            isinstance(url, str) and url in urls
            for url in delivered
        )
    ):
        raise RuntimeError("GASの応答が正しくありません")

    return set(delivered)


# 架空ニュースの重複防止付きLINE配信
def deliver_test_news(articles):

    if not isinstance(articles, list) or not 1 <= len(articles) <= 10:
        raise ValueError("記事件数が正しくありません")

    payload = []

    for article in articles:

        title = article.get("title", "")
        url = article.get("url", "")

        # 本番ニュースの配信制限
        if (
            not isinstance(title, str)
            or not title.strip()
            or len(title) > 1000
            or not isinstance(url, str)
            or len(url) > 2048
            or not re.fullmatch(
                r"https://example\.invalid/test/[a-zA-Z0-9_-]+",
                url
            )
        ):
            raise ValueError("テスト記事が正しくありません")

        payload.append({
            "title": title,
            "url": url
        })

    result = request_delivery_control(
        "deliver_test_news",
        articles=payload
    )

    count = result.get("count")
    sent = result.get("sent")
    duplicates = result.get("duplicates")

    if (
        not all(
            type(value) is int and value >= 0
            for value in (count, sent, duplicates)
        )
        or count != len(payload)
        or sent + duplicates != count
    ):
        raise RuntimeError("GASの配信結果が正しくありません")

    return {
        "count": count,
        "sent": sent,
        "duplicates": duplicates
    }


# 接続・重複防止テスト
if __name__ == "__main__":

    import uuid

    try:

        article = {
            "title": "Python・GAS重複防止テスト",
            "url": (
                "https://example.invalid/test/"
                + str(uuid.uuid4())
            )
        }

        print("【1回目】")
        print(deliver_test_news([article]))

        print("\n【2回目】")
        print(deliver_test_news([article]))

        delivered = check_delivered_news(
            [article["url"]]
        )

        print("\n配信済み確認：")
        print(
            "成功"
            if article["url"] in delivered
            else "失敗"
        )

    except Exception as error:

        print("テスト失敗：", error)