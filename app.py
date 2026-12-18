import json
import re
import secrets
import threading
from datetime import datetime
from pathlib import Path

from flask import (
    Flask,
    render_template,
    request,
    redirect,
    url_for,
    flash,
    session,
    abort
)

from credential_store import (
    save_credentials,
    load_credentials,
    get_credential_status
)

from line_client import send_line_message

from news_collector import (
    RSS_SOURCES,
    JST,
    collect_news,
    get_categories,
    get_sources,
    is_live_source_allowed,
    is_allowed_live_news_url
)

from translation_client import translate_title
from x_collector import collect_x_posts
from delivery_client import (
    deliver_test_news,
    deliver_live_news,
    save_schedule_settings,
    get_schedule_result
)


app = Flask(__name__)
app.secret_key = secrets.token_hex(32)
app.config["SESSION_COOKIE_SAMESITE"] = "Strict"
app.config["TRUSTED_HOSTS"] = ["127.0.0.1", "localhost"]

DATA_DIR = Path.home() / ".news_collector"
SETTINGS_FILE = DATA_DIR / "settings.json"

EXECUTION_LOCK = threading.Lock()

CATEGORIES = get_categories()

SOURCES = {
    key: value["name"]
    for key, value in RSS_SOURCES.items()
}

SOURCES["x"] = "X\uff08\u4eba\u6c17\u6295\u7a3f\uff09"

CATEGORY_SOURCES = {
    category: get_sources(category)
    for category in CATEGORIES
}

DEFAULT_SETTINGS = {
    "category": "総合",
    "source": "mynavi",
    "keyword": "",
    "count": 3,
    "translate": True,
    "auto": False,
    "delivery_time": "06:00"
}

EXECUTION_STATUS = {
    "method": "－",
    "status": "待機中",
    "last_run": "－",
    "count": 0,
    "line_result": "－"
}


@app.after_request
def prevent_cache(response):
    response.headers["Cache-Control"] = "no-store"
    return response


def load_settings():

    settings = DEFAULT_SETTINGS.copy()

    if SETTINGS_FILE.exists():

        with SETTINGS_FILE.open("r", encoding="utf-8") as f:
            saved = json.load(f)

        settings.update(saved)

        # 旧設定からの移行
        if "category" not in saved:

            source = RSS_SOURCES.get(settings["source"])

            if source:
                settings["category"] = next(
                    iter(source["categories"])
                )

            settings["auto"] = False

    category = settings["category"]

    if category not in CATEGORIES:
        category = "総合"

    settings["category"] = category

    valid_sources = [
        source["id"]
        for source in get_sources(category)
    ]

    if settings["source"] not in valid_sources:
        settings["source"] = valid_sources[0]

    return settings


def save_settings(settings):

    DATA_DIR.mkdir(parents=True, exist_ok=True)

    temp_file = DATA_DIR / f"{secrets.token_hex(8)}.tmp"

    try:

        with temp_file.open("w", encoding="utf-8") as f:

            json.dump(
                settings,
                f,
                ensure_ascii=False,
                indent=4
            )

        temp_file.replace(SETTINGS_FILE)

    finally:
        temp_file.unlink(missing_ok=True)


def get_csrf_token():

    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)

    return session["csrf_token"]


def check_csrf():

    token = request.form.get("csrf_token", "")

    if not secrets.compare_digest(token, get_csrf_token()):
        abort(403)


# 入力内容の確認
def read_form_settings(settings):

    category = request.form.get(
        "category",
        settings["category"]
    )

    source = request.form.get("source", "")
    keyword = request.form.get("keyword", "").strip()
    translate = request.form.get("translate") == "on"
    auto = request.form.get("auto") == "on"

    delivery_time = request.form.get(
        "delivery_time",
        settings["delivery_time"]
    )

    count = int(request.form.get("count", "3"))

    if category not in CATEGORIES:
        raise ValueError("カテゴリーが正しくありません")

    valid_sources = [
        item["id"]
        for item in get_sources(category)
    ]

    if source not in valid_sources:
        raise ValueError("取得先が正しくありません")

    if not 1 <= count <= 10:
        raise ValueError("取得件数は1～10件です")

    if len(keyword) > 100:
        raise ValueError("キーワードは100文字以内です")

    if not re.fullmatch(
        r"(?:[01][0-9]|2[0-3]):[0-5][0-9]",
        delivery_time
    ):
        raise ValueError("配信時刻が正しくありません")

    return {
        "category": category,
        "source": source,
        "keyword": keyword,
        "count": count,
        "translate": translate,
        "auto": auto,
        "delivery_time": delivery_time
    }


# LINEメッセージ作成
def build_line_message(articles, translate, test_mode=False):

    messages = []

    for article in articles:

        original_title = article["title"]

        title = translate_title(
            original_title,
            translate,
            article["language"]
        )

        lines = [
            f"📰 {title}",
            f"📅 {article['published_at']}",
            article["url"]
        ]

        if title != original_title:
            lines.append("※タイトルは日本語翻訳です")

        messages.append("\n".join(lines))

    message = "\n\n──────────\n\n".join(messages)

    if test_mode:
        message = "【テスト配信・架空ニュース】\n\n" + message

    if len(message.encode("utf-16-le")) // 2 > 5000:
        raise ValueError(
            "送信文字数が上限を超えています。取得件数を減らしてください"
        )

    return message


# 架空ニュース作成
def create_test_news(settings):

    articles = []

    language = RSS_SOURCES[
        settings["source"]
    ]["language"]

    for number in range(1, settings["count"] + 1):

        if language == "en":
            title = f"Sample Technology News {number}"
        else:
            title = f"架空の最新ニュース {number}"

        articles.append({
            "title": title,
            "url": f"https://example.invalid/test/news-{number}",
            "published_at": datetime.now(JST).strftime(
                "%Y/%m/%d %H:%M"
            ),
            "language": language
        })

    return articles


# 手動取得・LINE配信
def run_manual(settings, test_mode=False):

    if not EXECUTION_LOCK.acquire(blocking=False):
        flash("すでに実行中です", "error")
        return

    delivery_started = False

    try:

        EXECUTION_STATUS.update({
            "method": "テスト配信" if test_mode else "手動配信",
            "status": "実行中",
            "last_run": datetime.now(JST).strftime(
                "%Y/%m/%d %H:%M:%S"
            ),
            "count": 0,
            "line_result": "未送信"
        })

        if test_mode:

            if settings["source"] == "x":

                posts = collect_x_posts(
                    category=settings["category"],
                    keyword=settings["keyword"],
                    limit=settings["count"],
                    test_mode=True
                )

                articles = [
                    {
                        "title": (
                            f"{post['text']} "
                            f"({post['score']} points)"
                        ),
                        "url": post["url"],
                        "published_at": post["published_at"],
                        "language": post["language"]
                    }
                    for post in posts
                ]

            else:
                articles = create_test_news(settings)

        else:

            # Xの本番取得・配信は引き続き禁止
            if settings["source"] == "x":
                raise RuntimeError(
                    "Xの本番取得は現在無効です"
                )

            if not is_live_source_allowed(settings["source"]):
                raise RuntimeError(
                    "この配信元は本番配信が許可されていません"
                )

            articles = collect_news(
                source_id=settings["source"],
                category=settings["category"],
                keyword=settings["keyword"],
                limit=settings["count"]
            )

        EXECUTION_STATUS["count"] = len(articles)

        if not articles:

            EXECUTION_STATUS["status"] = "完了"
            EXECUTION_STATUS["line_result"] = "対象記事なし"

            flash("該当するニュースがありません", "success")
            return

        # 本番配信は全記事の許可を確認してから翻訳・送信する
        if not test_mode:

            if not all(
                isinstance(article, dict)
                and article.get("delivery_allowed") is True
                and article.get("source_id") == settings["source"]
                and is_allowed_live_news_url(
                    article.get("source_id"),
                    article.get("url")
                )
                for article in articles
            ):

                raise ValueError(
                    "配信許可条件に一致しない記事があります。"
                    "本番ニュースは配信していません。"
                )

        for article in articles:

            original = article["title"]

            translated = translate_title(
                original,
                settings["translate"],
                article["language"]
            )

            if translated != original:
                translated += "※翻訳"

            article["title"] = translated

        # 架空ニュースと本番ニュースの配信経路を分離
        delivery_started = True

        if test_mode:
            result = deliver_test_news(articles)
        else:
            result = deliver_live_news(articles)

        sent = result["sent"]
        duplicates = result["duplicates"]
        recovered = result.get("recovered", 0)

        EXECUTION_STATUS["status"] = "完了"

        EXECUTION_STATUS["line_result"] = (
            f"配信：{sent}件 / "
            f"重複除外：{duplicates}件"
        )

        if recovered:
            EXECUTION_STATUS["line_result"] += (
                f" / 前回分の復旧：{recovered}件"
            )

        flash(
            EXECUTION_STATUS["line_result"],
            "success"
        )

    except (ValueError, RuntimeError) as e:

        EXECUTION_STATUS["status"] = "エラー"
        EXECUTION_STATUS["line_result"] = (
            "処理失敗・送信状況要確認"
            if delivery_started else "処理失敗・未送信"
        )

        flash(str(e), "error")

    except Exception:

        EXECUTION_STATUS["status"] = "エラー"
        EXECUTION_STATUS["line_result"] = (
            "処理失敗・送信状況要確認"
            if delivery_started else "処理失敗・未送信"
        )

        flash(
            "ニュース取得または配信処理に失敗しました",
            "error"
        )

    finally:
        EXECUTION_LOCK.release()


# Latest manual or scheduled execution result
def get_latest_execution_status():

    local = EXECUTION_STATUS.copy()

    try:
        cloud = get_schedule_result()

        cloud_time = cloud["last_run"]
        local_time = local["last_run"]

        if cloud_time != "\uff0d":
            cloud_date = datetime.strptime(
                cloud_time, "%Y/%m/%d %H:%M:%S"
            )

            if (
                local_time == "\uff0d"
                or cloud_date > datetime.strptime(
                    local_time, "%Y/%m/%d %H:%M:%S"
                )
            ):
                # GASの本番・テスト配信の表示を区別
                is_live = cloud["line_result"].startswith("【本番】")

                cloud["method"] = (
                    "自動配信" if is_live else "自動配信（テスト）"
                )

                # 内部の本番識別用マークは画面の結果欄には表示しない
                if is_live:
                    cloud["line_result"] = cloud["line_result"].removeprefix(
                        "【本番】"
                    )

                return cloud

    except Exception:
        flash(
            "GAS\u306e\u6700\u65b0\u7d50\u679c\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f",
            "error"
        )

    return local


@app.route("/", methods=["GET", "POST"])
def index():

    settings = load_settings()

    if request.method == "POST":

        check_csrf()

        action = request.form.get("action", "save")

        try:

            new_settings = read_form_settings(settings)

            if action == "save":

                try:
                    save_schedule_settings(new_settings)
                    save_settings(new_settings)
                    flash("\u8a2d\u5b9a\u3092\u30d1\u30bd\u30b3\u30f3\u3068GAS\u306b\u4fdd\u5b58\u3057\u307e\u3057\u305f", "success")
                except (RuntimeError, OSError):
                    flash("\u8a2d\u5b9a\u306e\u540c\u671f\u306b\u5931\u6557\u3057\u307e\u3057\u305f\u3002\u518d\u5ea6\u4fdd\u5b58\u3057\u3066\u304f\u3060\u3055\u3044", "error")

            elif action == "manual":

                run_manual(new_settings)

            elif action == "test_delivery":

                run_manual(new_settings, test_mode=True)

            else:

                flash("無効な操作です", "error")

        except ValueError as e:

            flash(str(e), "error")

        except OSError:

            flash("設定の保存に失敗しました", "error")

        return redirect(url_for("index"))

    return render_template(
        "index.html",
        settings=settings,
        sources=SOURCES,
        categories=CATEGORIES,
        category_sources=CATEGORY_SOURCES,
        execution_status=get_latest_execution_status(),
        csrf_token=get_csrf_token()
    )


@app.route("/settings", methods=["GET", "POST"])
def settings():

    if request.method == "POST":

        check_csrf()

        action = request.form.get("action")

        try:

            credentials = load_credentials()

        except Exception:

            flash("認証情報を読み込めませんでした", "error")

            return redirect(url_for("settings"))

        # 認証情報の保存
        if action == "save":

            keys = (
                "line_token",
                "line_user_id",
                "x_token",
                "gas_url",
                "gas_token"
            )

            new_credentials = {
                key: request.form.get(key, "").strip()
                for key in keys
            }

            merged = {
                key: new_credentials[key]
                or credentials.get(key)
                or ""
                for key in keys
            }

            if not merged["line_token"] or not merged["line_user_id"]:

                flash(
                    "LINE認証情報を入力してください",
                    "error"
                )

            elif not re.fullmatch(
                r"U[0-9a-f]{32}",
                merged["line_user_id"]
            ):

                flash(
                    "LINEユーザーIDの形式が正しくありません",
                    "error"
                )

            elif bool(merged["gas_url"]) != bool(merged["gas_token"]):

                flash(
                    "GASのURLと認証キーを両方入力してください",
                    "error"
                )

            elif merged["gas_url"] and not re.fullmatch(
                r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec",
                merged["gas_url"]
            ):

                flash(
                    "GASのURLの形式が正しくありません",
                    "error"
                )

            elif merged["gas_token"] and not re.fullmatch(
                r"[0-9a-f]{64}",
                merged["gas_token"]
            ):

                flash(
                    "GAS認証キーの形式が正しくありません",
                    "error"
                )

            else:

                try:

                    save_credentials(new_credentials)

                    flash(
                        "認証情報を保存しました",
                        "success"
                    )

                except Exception:

                    flash(
                        "認証情報の保存に失敗しました",
                        "error"
                    )

        # LINE接続テスト
        elif action == "test_line":

            try:

                article = {
                    "title": "架空の最新ニュース",
                    "url": "https://example.com/news/1",
                    "published_at": datetime.now(JST).strftime(
                        "%Y/%m/%d %H:%M"
                    ),
                    "language": "ja"
                }

                message = build_line_message(
                    [article],
                    False,
                    test_mode=True
                )

                success = send_line_message(
                    credentials["line_token"],
                    credentials["line_user_id"],
                    message
                )

                if success:

                    flash(
                        "送信受付成功！LINEをご確認ください",
                        "success"
                    )

                else:

                    flash(
                        "LINE送信に失敗しました",
                        "error"
                    )

            except Exception:

                flash(
                    "LINE接続テストに失敗しました",
                    "error"
                )

        # GAS接続テスト
        elif action == "test_gas":

            try:

                original = "Today is a sunny day."

                translated = translate_title(
                    original,
                    True,
                    "en"
                )

                if (
                    translated
                    and translated != original
                    and re.search(
                        r"[ぁ-んァ-ヶ一-龯]",
                        translated
                    )
                ):

                    flash(
                        f"GAS接続テスト成功：{translated}",
                        "success"
                    )

                else:

                    flash(
                        "GAS接続または翻訳を確認できませんでした",
                        "error"
                    )

            except Exception:

                flash(
                    "GAS接続テストに失敗しました",
                    "error"
                )

        else:

            flash("無効な操作です", "error")

        return redirect(url_for("settings"))

    try:

        credential_status = get_credential_status()

    except Exception:

        credential_status = {
            "line_token": False,
            "line_user_id": False,
            "x_token": False,
            "gas_url": False,
            "gas_token": False
        }

        flash(
            "認証情報を読み込めませんでした",
            "error"
        )

    return render_template(
        "settings.html",
        credential_status=credential_status,
        csrf_token=get_csrf_token()
    )


# 手動配信・本番配信の単体テスト
# 外部API接続・LINE送信・設定ファイル変更なし
def test_manual_live_delivery():

    import sys
    from copy import deepcopy
    from unittest.mock import patch

    module = sys.modules[__name__]

    article = {
        "title": "検証用ニュース",
        "url": "https://news.mynavi.jp/article/test/",
        "published_at": "2099/01/01 06:00",
        "language": "ja",
        "source_id": "mynavi",
        "delivery_allowed": True
    }

    live_result = {
        "count": 1,
        "sent": 1,
        "duplicates": 0,
        "recovered": 0
    }

    test_result = {
        "count": 1,
        "sent": 1,
        "duplicates": 0
    }

    settings = {**DEFAULT_SETTINGS, "count": 1}

    def check(
        articles=None,
        test_mode=False,
        selected=None,
        result=None,
        error=None,
        translated=None
    ):

        source_articles = (
            deepcopy([article])
            if articles is None else deepcopy(articles)
        )

        posts = [{
            "text": "架空のX投稿",
            "score": 100,
            "url": "https://example.invalid/test/x-sample",
            "published_at": "2099/01/01",
            "language": "ja"
        }]

        effective = (
            settings.copy()
            if selected is None else {**settings, **selected}
        )

        response = live_result if result is None else result

        with (
            patch.object(module, "flash") as mock_flash,
            patch.object(module, "collect_news",
                         return_value=source_articles) as mock_collect,
            patch.object(module, "collect_x_posts",
                         return_value=posts) as mock_x,
            patch.object(
                module, "translate_title",
                side_effect=lambda title, enabled, language:
                    title if translated is None else translated
            ) as mock_translate,
            patch.object(module, "deliver_live_news",
                         return_value=response,
                         side_effect=error) as mock_live,
            patch.object(module, "deliver_test_news",
                         return_value=test_result) as mock_test
        ):

            run_manual(effective, test_mode=test_mode)

            return {
                "status": EXECUTION_STATUS.copy(),
                "live_calls": mock_live.call_count,
                "test_calls": mock_test.call_count,
                "collect_calls": mock_collect.call_count,
                "x_calls": mock_x.call_count,
                "translate_calls": mock_translate.call_count,
                "live_articles": (
                    mock_live.call_args.args[0]
                    if mock_live.called else []
                ),
                "test_articles": (
                    mock_test.call_args.args[0]
                    if mock_test.called else []
                ),
                "messages": mock_flash.call_args_list,
                "lock_released": not EXECUTION_LOCK.locked()
            }

    def normal():

        result = check()

        return (
            result["status"]["status"] == "完了"
            and result["status"]["method"] == "手動配信"
            and result["live_calls"] == 1
            and result["test_calls"] == 0
            and result["collect_calls"] == 1
            and result["lock_released"]
        )

    def translation():

        result = check(translated="日本語の検証タイトル")

        return (
            result["live_calls"] == 1
            and result["live_articles"][0]["title"]
            == "日本語の検証タイトル※翻訳"
            and result["live_articles"][0]["source_id"] == "mynavi"
        )

    def no_articles():

        result = check(articles=[])

        return (
            result["status"]["line_result"] == "対象記事なし"
            and result["live_calls"] == 0
            and result["test_calls"] == 0
        )

    def rejected(articles):

        result = check(articles=articles)

        return (
            result["status"]["status"] == "エラー"
            and result["live_calls"] == 0
            and result["test_calls"] == 0
            and result["translate_calls"] == 0
            and result["lock_released"]
        )

    def x_rejected():

        result = check(selected={"source": "x"})

        return (
            result["status"]["status"] == "エラー"
            and result["collect_calls"] == 0
            and result["x_calls"] == 0
            and result["live_calls"] == 0
            and result["test_calls"] == 0
        )

    def rss_test():

        result = check(test_mode=True)

        return (
            result["status"]["method"] == "テスト配信"
            and result["test_calls"] == 1
            and result["live_calls"] == 0
            and result["collect_calls"] == 0
            and result["test_articles"][0]["url"].startswith(
                "https://example.invalid/test/"
            )
        )

    def x_test():

        result = check(test_mode=True, selected={"source": "x"})

        return (
            result["x_calls"] == 1
            and result["test_calls"] == 1
            and result["live_calls"] == 0
            and result["collect_calls"] == 0
        )

    def duplicate_and_recovery():

        result = check(result={
            "count": 1,
            "sent": 0,
            "duplicates": 1,
            "recovered": 1
        })

        return (
            result["status"]["status"] == "完了"
            and "重複除外：1件" in result["status"]["line_result"]
            and "前回分の復旧：1件" in result["status"]["line_result"]
        )

    def delivery_error():

        result = check(error=RuntimeError("模擬配信エラー"))

        return (
            result["status"]["status"] == "エラー"
            and "送信状況要確認" in result["status"]["line_result"]
            and result["lock_released"]
        )

    cases = [
        ("RSS本番手動配信", normal),
        ("翻訳と配信元情報の維持", translation),
        ("対象記事なし", no_articles),
        ("許可OFF記事を拒否", lambda: rejected([
            {**article, "delivery_allowed": False}
        ])),
        ("許可対象外URLを拒否", lambda: rejected([
            {**article, "url": "https://example.invalid/test/sample"}
        ])),
        ("配信元の不一致を拒否", lambda: rejected([
            {**article, "source_id": "eff",
             "url": "https://www.eff.org/deeplinks/test"}
        ])),
        ("X本番取得・配信を拒否", x_rejected),
        ("RSSテスト配信を維持", rss_test),
        ("Xテスト配信を維持", x_test),
        ("重複除外・復旧件数を表示", duplicate_and_recovery),
        ("配信エラー・ロック解除", delivery_error)
    ]

    saved_status = EXECUTION_STATUS.copy()
    passed = 0

    try:

        for name, run in cases:

            try:
                if not run():
                    raise AssertionError("期待結果と一致しません")
                passed += 1
                print("成功：" + name)
            except Exception as error:
                print(f"失敗：{name}：{error}")

    finally:
        EXECUTION_STATUS.clear()
        EXECUTION_STATUS.update(saved_status)

    print("====================")
    print(f"成功件数：{passed}")
    print(f"失敗件数：{len(cases) - passed}")
    print(f"合計：{passed} / {len(cases)}")
    print("====================")

    if passed != len(cases):
        raise AssertionError("手動配信テスト失敗")


if __name__ == "__main__":

    app.run(host="127.0.0.1", port=5000)
