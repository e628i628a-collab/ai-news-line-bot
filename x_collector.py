
import json
from pathlib import Path
from datetime import datetime, timedelta, timezone


JST = timezone(timedelta(hours=9))

ACCOUNTS_FILE = Path(__file__).resolve().parent / "x_accounts.json"

# 利用条件・料金確認前は本番取得を禁止
X_LIVE_ENABLED = False


# カテゴリー別アカウント取得
def load_accounts(category):

    with ACCOUNTS_FILE.open("r", encoding="utf-8") as f:
        accounts = json.load(f)

    if category == "すべて":
        selected = [
            username
            for usernames in accounts.values()
            for username in usernames
        ]
    else:
        selected = accounts.get(category, [])

    # 大文字・小文字を区別せず重複除外
    unique = {}

    for username in selected:

        unique.setdefault(
            username.lower(),
            username
        )

    return list(unique.values())


# 人気度計算
def calculate_score(metrics):

    return (
        metrics.get("like_count", 0)
        + metrics.get("retweet_count", 0) * 2
        + metrics.get("reply_count", 0)
        + metrics.get("quote_count", 0) * 2
    )


# 人気順・キーワード・重複除外
def rank_posts(posts, keyword="", limit=3):

    if not 1 <= limit <= 10:
        raise ValueError("取得件数は1～10件です")

    results = []
    seen = set()

    for post in posts:

        if keyword.lower() not in post["text"].lower():
            continue

        if post["id"] in seen:
            continue

        seen.add(post["id"])

        item = post.copy()

        item["score"] = calculate_score(
            post.get("public_metrics", {})
        )

        results.append(item)

    results.sort(
        key=lambda item: item["score"],
        reverse=True
    )

    return results[:limit]


# ローカル・クラウド共通の架空投稿ID
def create_test_post_id(post_date, username, number):

    date_key = post_date.strftime("%Y%m%d")

    return (
        f"x-{date_key}-"
        f"{username.lower()}-{number}"
    )


# 架空のX投稿を生成
def create_test_posts(category, today=None):

    accounts = load_accounts(category)

    if not accounts:
        accounts = ["sample_account"]

    if today is None:
        today = datetime.now(JST).date()

    yesterday = today - timedelta(days=1)

    posts = []

    for username in accounts:

        # カテゴリーや登録順に依存しない人気度
        account_weight = sum(
            ord(character)
            for character in username.lower()
        )

        for number in range(1, 11):

            post_id = create_test_post_id(
                yesterday,
                username,
                number
            )

            posts.append({
                "id": post_id,
                "username": username,
                "text": (
                    f"架空のX投稿 "
                    f"{username} AI ニュース {number}"
                ),
                "url": (
                    f"https://example.invalid/test/{post_id}"
                ),
                "published_at": str(yesterday),
                "language": "ja",
                "public_metrics": {
                    "like_count": account_weight * number,
                    "retweet_count": number * 10,
                    "reply_count": number * 5,
                    "quote_count": number * 2
                }
            })

    return posts


# X投稿取得
def collect_x_posts(
    category,
    keyword="",
    limit=3,
    test_mode=True
):

    if not test_mode:
        raise RuntimeError(
            "Xの本番取得は現在無効です"
        )

    posts = create_test_posts(category)

    return rank_posts(posts, keyword, limit)


# 共通投稿IDのテスト
def test_x_post_identity():

    today = datetime(2099, 1, 1).date()

    yesterday = today - timedelta(days=1)

    expected = "x-20981231-openai-1"

    # 1. 共通ID形式
    assert create_test_post_id(
        yesterday, "OpenAI", 1
    ) == expected

    print("成功：共通投稿ID")

    # 2. 大文字・小文字の統一
    assert create_test_post_id(
        yesterday, "OPENAI", 1
    ) == expected

    print("成功：ユーザー名の統一")

    # 3. アカウント別ID
    assert create_test_post_id(
        yesterday, "GoogleDeepMind", 1
    ) != expected

    print("成功：アカウント別識別")

    # 4. 日付別ID
    assert create_test_post_id(
        today, "OpenAI", 1
    ) != expected

    print("成功：日付別識別")

    # 5. カテゴリー間の投稿統一
    it_posts = create_test_posts("IT", today)

    all_posts = create_test_posts("すべて", today)

    all_by_id = {
        post["id"]: post
        for post in all_posts
    }

    assert all(
        post["id"] in all_by_id
        and post["url"] == all_by_id[post["id"]]["url"]
        and post["text"] == all_by_id[post["id"]]["text"]
        and post["public_metrics"]
        == all_by_id[post["id"]]["public_metrics"]
        for post in it_posts
    )

    print("成功：カテゴリー間の投稿統一")

    # 6. 人気順確認
    ranked = rank_posts(it_posts, "AI", 3)

    assert len(ranked) == 3

    assert all(
        ranked[index]["score"]
        >= ranked[index + 1]["score"]
        for index in range(len(ranked) - 1)
    )

    print("成功：人気順")

    # 7. 重複除外
    assert len(
        rank_posts(
            [it_posts[0], it_posts[0]],
            "",
            3
        )
    ) == 1

    print("成功：重複除外")

    # 8. 該当投稿なし
    assert rank_posts(
        it_posts,
        "NO_MATCH_987654321",
        3
    ) == []

    print("成功：該当投稿なし")

    # 9. 本番取得制限
    try:

        collect_x_posts(
            category="IT",
            test_mode=False
        )

    except RuntimeError:

        print("成功：本番取得制限")

    else:

        raise AssertionError("本番取得制限テスト失敗")

    print("====================")
    print("成功件数：9")
    print("失敗件数：0")
    print("合計：9 / 9")
    print("====================")


if __name__ == "__main__":

    results = collect_x_posts(
        category="IT",
        keyword="AI",
        limit=3,
        test_mode=True
    )

    for index, post in enumerate(results, start=1):

        print(f"{index}位：{post['username']}")
        print(f"人気度：{post['score']}点")
        print(post["text"])
        print(post["url"])
        print("-" * 30)
