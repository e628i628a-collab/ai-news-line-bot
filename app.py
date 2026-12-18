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
    get_sources
)

from translation_client import translate_title
from x_collector import collect_x_posts
from delivery_client import (
    deliver_test_news,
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

    try:

        EXECUTION_STATUS.update({
            "method": "\u30c6\u30b9\u30c8\u914d\u4fe1" if test_mode else "\u624b\u52d5\u53d6\u5f97",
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

            if settings["source"] == "x":
                raise RuntimeError(
                    "\u0058\u306e\u672c\u756a\u53d6\u5f97\u306f\u73fe\u5728\u7121\u52b9\u3067\u3059"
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

        # 利用許諾が未確認のニュースは配信しない
        if not test_mode:

            EXECUTION_STATUS["status"] = "取得完了"
            EXECUTION_STATUS["line_result"] = "配信制限中"

            flash(
                "ニュースを取得しました。利用許諾確認前のためLINE配信は行いません",
                "success"
            )

            return

        for article in articles:

            original = article["title"]

            translated = translate_title(
                original,
                settings["translate"],
                article["language"]
            )

            if translated != original:
                translated += "\u203b\u7ffb\u8a33"

            article["title"] = translated

        result = deliver_test_news(articles)

        sent = result["sent"]
        duplicates = result["duplicates"]

        EXECUTION_STATUS["status"] = "\u5b8c\u4e86"

        EXECUTION_STATUS["line_result"] = (
            f"\u914d\u4fe1\uff1a{sent}\u4ef6 / "
            f"\u91cd\u8907\u9664\u5916\uff1a{duplicates}\u4ef6"
        )

        flash(
            EXECUTION_STATUS["line_result"],
            "success"
        )

    except (ValueError, RuntimeError) as e:

        EXECUTION_STATUS["status"] = "エラー"
        EXECUTION_STATUS["line_result"] = "処理失敗"

        flash(str(e), "error")

    except Exception:

        EXECUTION_STATUS["status"] = "エラー"
        EXECUTION_STATUS["line_result"] = "処理失敗"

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
                cloud["method"] = "\u81ea\u52d5\u914d\u4fe1\uff08\u30c6\u30b9\u30c8\uff09"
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


if __name__ == "__main__":

    app.run(host="127.0.0.1", port=5000)