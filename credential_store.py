import keyring
from keyring.backends.Windows import WinVaultKeyring

SERVICE_NAME = "NewsCollector"

CREDENTIAL_KEYS = (
    "line_token",
    "line_user_id",
    "x_token",
    "gas_url",
    "gas_token",
)


def get_backend():
    backend = keyring.get_keyring()

    if not isinstance(backend, WinVaultKeyring):
        raise RuntimeError(
            "Windows資格情報マネージャーを利用できません"
        )

    return backend


def save_credentials(credentials):
    backend = get_backend()

    for key in CREDENTIAL_KEYS:
        value = credentials.get(key, "").strip()

        if value:
            backend.set_password(
                SERVICE_NAME,
                key,
                value
            )


def load_credentials():
    backend = get_backend()

    return {
        key: backend.get_password(
            SERVICE_NAME,
            key
        ) or ""
        for key in CREDENTIAL_KEYS
    }


def get_credential_status():
    credentials = load_credentials()

    return {
        key: bool(value)
        for key, value in credentials.items()
    }


def delete_credential(key):
    if key not in CREDENTIAL_KEYS:
        raise ValueError("無効な認証情報です")

    backend = get_backend()

    if backend.get_password(SERVICE_NAME, key):
        backend.delete_password(SERVICE_NAME, key)