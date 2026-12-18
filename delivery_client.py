import json
import re
import urllib.request

from pathlib import Path
from credential_store import load_credentials
from news_collector import is_allowed_live_news_url


X_ACCOUNTS_FILE = (
    Path(__file__).resolve().parent / "x_accounts.json"
)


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


# 本番記事のタイトル確認
def is_valid_live_news_title(title):

    if not isinstance(title, str) or not title.strip():
        return False

    try:
        # GASの文字数判定に合わせる
        return len(title.encode("utf-16-le")) // 2 <= 1000
    except UnicodeEncodeError:
        return False


# 本番ニュース専用の重複防止付きLINE配信
def deliver_live_news(articles):

    if not isinstance(articles, list) or not 1 <= len(articles) <= 10:
        raise ValueError("記事件数が正しくありません")

    payload = []

    for article in articles:

        if not isinstance(article, dict):
            raise ValueError("記事データが正しくありません")

        title = article.get("title")
        url = article.get("url")
        source_id = article.get("source_id")

        # 取得時と送信時の両方で配信許可を確認
        if (
            article.get("delivery_allowed") is not True
            or not is_valid_live_news_title(title)
            or not is_allowed_live_news_url(source_id, url)
        ):
            raise ValueError(
                "本番ニュースの配信元・記事URL・タイトルが正しくありません"
            )

        # 許可判定はGASで再確認されるため、フラグは送らない
        payload.append({
            "title": title,
            "url": url,
            "source_id": source_id
        })

    result = request_delivery_control(
        "deliver_live_news",
        articles=payload
    )

    if not isinstance(result, dict) or result.get("success") is not True:
        raise RuntimeError("GASの配信結果が正しくありません")

    count = result.get("count")
    sent = result.get("sent")
    duplicates = result.get("duplicates")
    recovered = result.get("recovered")

    if (
        not all(
            type(value) is int and 0 <= value <= 10
            for value in (count, sent, duplicates, recovered)
        )
        or count != len(payload)
        or sent + duplicates != count
    ):
        raise RuntimeError("GASの配信結果が正しくありません")

    return {
        "count": count,
        "sent": sent,
        "duplicates": duplicates,
        "recovered": recovered
    }


# Xアカウント設定の読み込み・検証
def load_x_account_settings():

    try:

        with X_ACCOUNTS_FILE.open(
            "r", encoding="utf-8"
        ) as file:

            accounts = json.load(file)

    except (OSError, ValueError):

        raise RuntimeError(
            "Xアカウント設定ファイルを読み込めません"
        ) from None

    if not isinstance(accounts, dict) or len(accounts) > 30:

        raise RuntimeError(
            "Xアカウント設定が正しくありません"
        )

    for category, usernames in accounts.items():

        if (
            not isinstance(category, str)
            or not category
            or len(category) > 100
            or not isinstance(usernames, list)
            or len(usernames) > 30
        ):

            raise RuntimeError(
                "Xカテゴリー設定が正しくありません"
            )

        for username in usernames:

            if (
                not isinstance(username, str)
                or not re.fullmatch(
                    r"[A-Za-z0-9_]{1,15}",
                    username
                )
            ):

                raise RuntimeError(
                    "Xユーザー名が正しくありません"
                )

    size = len(
        json.dumps(
            accounts,
            ensure_ascii=False,
            separators=(",", ":")
        ).encode("utf-8")
    )

    if size > 8000:

        raise RuntimeError(
            "Xアカウント設定が大きすぎます"
        )

    return accounts


# 自動配信設定をGASへ保存
def save_schedule_settings(settings):

    payload = {
        "category": settings["category"],
        "source": settings["source"],
        "keyword": settings["keyword"],
        "count": settings["count"],
        "translate": settings["translate"],
        "auto": settings["auto"],
        "delivery_time": settings["delivery_time"]
    }

    params = {
        "settings": payload
    }

    # X選択時はアカウント設定も同期
    accounts = None

    if payload["source"] == "x":

        accounts = load_x_account_settings()

        params["x_accounts"] = accounts

    result = request_delivery_control(
        "save_schedule",
        **params
    )

    saved = result.get("settings")

    if not isinstance(saved, dict) or saved != payload:

        raise RuntimeError(
            "GASの自動配信設定の保存を確認できませんでした"
        )

    # Xアカウント設定の同期結果確認
    if accounts is not None:

        saved_accounts = result.get("x_accounts")

        if (
            not isinstance(saved_accounts, dict)
            or saved_accounts != accounts
        ):

            raise RuntimeError(
                "GASのXアカウント設定の同期を確認できませんでした"
            )

    return saved


# 自動配信の最新結果取得
def get_schedule_result():

    response = request_delivery_control(
        "get_schedule_result"
    )

    result = response.get("result")

    if not isinstance(result, dict):
        raise RuntimeError(
            "GASの自動配信結果が正しくありません"
        )

    status = result.get("status")
    last_run = result.get("last_run")
    count = result.get("count")
    sent = result.get("sent")
    duplicates = result.get("duplicates")
    line_result = result.get("line_result")

    if (
        not isinstance(status, str)
        or not isinstance(last_run, str)
        or not isinstance(line_result, str)
        or not all(
            type(value) is int and 0 <= value <= 10
            for value in (count, sent, duplicates)
        )
        or sent + duplicates > count
        or (
            status == "完了"
            and sent + duplicates != count
        )
    ):
        raise RuntimeError(
            "GASの自動配信結果が正しくありません"
        )

    return {
        "status": status,
        "last_run": last_run,
        "count": count,
        "sent": sent,
        "duplicates": duplicates,
        "line_result": line_result
    }


# Xアカウント設定の読み込みテスト
# GASへの保存・LINE送信なし
def test_x_account_settings():

    accounts = load_x_account_settings()

    print("カテゴリー数：", len(accounts))

    print(
        "登録アカウント数：",
        sum(len(usernames) for usernames in accounts.values())
    )

    print("Xアカウント設定読み込み：成功")


# 本番配信クライアントの単体テスト
# GASへの接続・LINE送信・認証情報の読み込みなし
def test_live_delivery_client():

    from unittest.mock import patch
    import sys

    article = {
        "title": "検証用ニュース",
        "source_id": "mynavi",
        "url": "https://news.mynavi.jp/article/test/",
        "delivery_allowed": True
    }

    success = {
        "success": True,
        "count": 1,
        "sent": 1,
        "duplicates": 0,
        "recovered": 0
    }

    module = sys.modules[__name__]

    def reject(articles):
        with patch.object(module, "request_delivery_control") as mock:
            try:
                deliver_live_news(articles)
            except ValueError:
                mock.assert_not_called()
                return True
            return False

    def reject_result(result):
        with patch.object(
            module, "request_delivery_control",
            return_value=result
        ):
            try:
                deliver_live_news([article])
            except RuntimeError:
                return True
            return False

    def normal():
        with patch.object(
            module, "request_delivery_control",
            return_value=success
        ) as mock:
            result = deliver_live_news([article])
            mock.assert_called_once_with(
                "deliver_live_news",
                articles=[{
                    "title": article["title"],
                    "url": article["url"],
                    "source_id": article["source_id"]
                }]
            )
            return result == {
                "count": 1, "sent": 1,
                "duplicates": 0, "recovered": 0
            }

    def recovered():
        response = {
            **success, "sent": 0,
            "duplicates": 1, "recovered": 1
        }
        with patch.object(
            module, "request_delivery_control",
            return_value=response
        ):
            result = deliver_live_news([article])
            return (
                result["sent"] == 0
                and result["duplicates"] == 1
                and result["recovered"] == 1
            )

    def test_mode():
        test_article = {
            "title": "架空ニュース",
            "url": "https://example.invalid/test/sample"
        }
        with patch.object(
            module, "request_delivery_control",
            return_value={
                "success": True, "count": 1,
                "sent": 1, "duplicates": 0
            }
        ) as mock:
            result = deliver_test_news([test_article])
            mock.assert_called_once_with(
                "deliver_test_news", articles=[test_article]
            )
            return result["sent"] == 1

    def reject_real_in_test():
        with patch.object(module, "request_delivery_control") as mock:
            try:
                deliver_test_news([article])
            except ValueError:
                mock.assert_not_called()
                return True
            return False

    def connection_error():
        with patch.object(
            module, "request_delivery_control",
            side_effect=RuntimeError("模擬接続エラー")
        ):
            try:
                deliver_live_news([article])
            except RuntimeError:
                return True
            return False

    cases = [
        ("本番配信リクエスト", normal),
        ("未確定配信の復旧結果", recovered),
        ("0件・11件を拒否",
         lambda: reject([]) and reject([article] * 11)),
        ("配信許可OFFを拒否",
         lambda: reject([{**article, "delivery_allowed": False}])),
        ("配信許可フラグなしを拒否",
         lambda: reject([{
             k: v for k, v in article.items()
             if k != "delivery_allowed"
         }])),
        ("X本番配信を拒否",
         lambda: reject([{
             **article, "source_id": "x",
             "url": "https://x.com/test/status/123"
         }])),
        ("配信元とURLの不一致を拒否",
         lambda: reject([{**article, "url": "https://www.eff.org/test"}])),
        ("架空URLを拒否",
         lambda: reject([{
             **article, "url": "https://example.invalid/test/sample"
         }])),
        ("空・文字数超過のタイトルを拒否",
         lambda: reject([{**article, "title": ""}])
         and reject([{**article, "title": "あ" * 1001}])),
        ("不正な件数応答を拒否",
         lambda: reject_result({**success, "sent": 2})),
        ("復旧件数なし・不正を拒否",
         lambda: reject_result({
             k: v for k, v in success.items() if k != "recovered"
         }) and reject_result({**success, "recovered": True})),
        ("接続失敗時はエラー", connection_error),
        ("既存テスト配信受付", test_mode),
        ("テスト配信に本番記事を渡すと拒否", reject_real_in_test),
    ]

    passed = 0

    for name, run in cases:

        try:
            if not run():
                raise AssertionError("期待結果と一致しません")
            passed += 1
            print("成功：" + name)
        except Exception as error:
            print(f"失敗：{name}：{error}")

    print("====================")
    print(f"成功件数：{passed}")
    print(f"失敗件数：{len(cases) - passed}")
    print(f"合計：{passed} / {len(cases)}")
    print("====================")

    if passed != len(cases):
        raise AssertionError("本番配信クライアントテスト失敗")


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
