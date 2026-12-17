import json
import re
import uuid
import urllib.request
import urllib.error


def send_line_message(token, user_id, message, retry_key=None):

    if not token:
        raise ValueError("LINEアクセストークンが未設定です")

    if not re.fullmatch(r"U[0-9a-f]{32}", user_id):
        raise ValueError("LINEユーザーIDが正しくありません")

    if not message.strip():
        raise ValueError("送信内容がありません")

    if len(message.encode("utf-16-le")) // 2 > 5000:
        raise ValueError("送信文字数が上限を超えています")

    url = "https://api.line.me/v2/bot/message/push"

    payload = {
        "to": user_id,
        "messages": [
            {
                "type": "text",
                "text": message
            }
        ]
    }

    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
        "X-Line-Retry-Key": retry_key or str(uuid.uuid4())
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST"
    )

    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return response.status == 200

    except urllib.error.HTTPError as e:
        if e.code == 409 and e.headers.get(
            "x-line-accepted-request-id"
        ):
            return True

        raise RuntimeError(
            f"LINE送信エラー：HTTP {e.code}"
        ) from None

    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError(
            "LINEとの通信に失敗しました"
        ) from None