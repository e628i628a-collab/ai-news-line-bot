import json
import re
import secrets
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


app = Flask(__name__)
app.secret_key = secrets.token_hex(32)
app.config["SESSION_COOKIE_SAMESITE"] = "Strict"
app.config["TRUSTED_HOSTS"] = ["127.0.0.1", "localhost"]

DATA_DIR = Path.home() / ".news_collector"
SETTINGS_FILE = DATA_DIR / "settings.json"

SOURCES = {
    "eff": "EFF（海外AI・IT）",
    "globalvoices": "Global Voices（国際・社会）",
    "digital": "デジタル庁",
    "meti": "経済産業省",
    "niigata": "新潟県（報道発表）",
    "osaka": "大阪市（地域情報）",
    "x": "X・旧Twitter（API契約が必要）"
}

DEFAULT_SETTINGS = {
    "source": "eff",
    "keyword": "AI",
    "count": 3,
    "translate": True,
    "auto": True,
    "delivery_time": "06:00"
}


@app.after_request
def prevent_cache(response):
    response.headers["Cache-Control"] = "no-store"
    return response


def load_settings():
    settings = DEFAULT_SETTINGS.copy()

    if SETTINGS_FILE.exists():
        with SETTINGS_FILE.open("r", encoding="utf-8") as f:
            settings.update(json.load(f))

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


@app.route("/", methods=["GET", "POST"])
def index():
    settings = load_settings()

    if request.method == "POST":

        check_csrf()

        source = request.form.get("source", "")
        keyword = request.form.get("keyword", "").strip()
        translate = request.form.get("translate") == "on"
        auto = request.form.get("auto") == "on"

        delivery_time = request.form.get(
            "delivery_time",
            settings["delivery_time"]
        )

        try:
            count = int(request.form.get("count", "3"))

            if source not in SOURCES:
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

            new_settings = {
                "source": source,
                "keyword": keyword,
                "count": count,
                "translate": translate and source != "x",
                "auto": auto,
                "delivery_time": delivery_time
            }

            save_settings(new_settings)
            flash("設定を保存しました", "success")

        except ValueError as e:
            flash(str(e), "error")

        except OSError:
            flash("設定の保存に失敗しました", "error")

        return redirect(url_for("index"))

    return render_template(
        "index.html",
        settings=settings,
        sources=SOURCES,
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

        if action == "save":

            new_credentials = {
                "line_token": request.form.get(
                    "line_token", ""
                ).strip(),

                "line_user_id": request.form.get(
                    "line_user_id", ""
                ).strip(),

                "x_token": request.form.get(
                    "x_token", ""
                ).strip()
            }

            line_token = (
                new_credentials["line_token"]
                or credentials["line_token"]
            )

            line_user_id = (
                new_credentials["line_user_id"]
                or credentials["line_user_id"]
            )

            if not line_token or not line_user_id:
                flash("LINE認証情報を入力してください", "error")

            elif not re.fullmatch(r"U[0-9a-f]{32}", line_user_id):
                flash("LINEユーザーIDの形式が正しくありません", "error")

            else:
                try:
                    save_credentials(new_credentials)
                    flash("認証情報を保存しました", "success")

                except Exception:
                    flash("認証情報の保存に失敗しました。登録状況を確認してください", "error")

        elif action == "test_line":

            try:
                success = send_line_message(
                    credentials["line_token"],
                    credentials["line_user_id"],
                    "✅ News Collector\nLINE接続テストです。"
                )

                if success:
                    flash(
                        "送信受付成功！LINEをご確認ください",
                        "success"
                    )
                else:
                    flash("LINE送信に失敗しました", "error")

            except (ValueError, RuntimeError) as e:
                flash(str(e), "error")

            except Exception:
                flash("LINE接続テストに失敗しました", "error")

        else:
            flash("無効な操作です", "error")

        return redirect(url_for("settings"))

    try:
        credential_status = get_credential_status()

    except Exception:
        credential_status = {
            "line_token": False,
            "line_user_id": False,
            "x_token": False
        }

        flash("認証情報を読み込めませんでした", "error")

    return render_template(
        "settings.html",
        credential_status=credential_status,
        csrf_token=get_csrf_token()
    )


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000)