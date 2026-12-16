"""Run only on the owner's trusted computer. No network, logs or command-line secrets."""

from pathlib import Path
import os, sys, pyotp, qrcode, getpass


def enroll():
    base = Path.home() / ".shawarma-enrollment"
    base.mkdir(mode=0o700, exist_ok=False)
    factor = pyotp.TOTP(pyotp.random_base32())
    image = base / "scan-once.png"
    try:
        with image.open("xb") as f:
            qrcode.make(
                factor.provisioning_uri(
                    name="owner@" + os.environ.get("DOMAIN", "example.com").strip(), issuer_name="ShawarmaAgent"
                )
            ).save(f, format="PNG")
        print(
            "Сканируйте локальный файл",
            image,
            "в Google Authenticator. QR никому не отправляйте.",
        )
        if not factor.verify(
            getpass.getpass(
                "Введите текущий шестизначный код здесь, в локальном терминале: "
            ).strip()
        ):
            raise SystemExit("Код не подтверждён. Ключ не сохранён.")
        with (base / "owner_totp").open("x") as f:
            f.write(factor.secret)
        print(
            "Привязка подтверждена. Защитите локальный файл owner_totp и сделайте отдельную зашифрованную копию."
        )
    finally:
        image.unlink(missing_ok=True)
        if not any(base.iterdir()):
            base.rmdir()


if __name__ == "__main__":
    if not sys.stdin.isatty():
        raise SystemExit("Требуется доверенный интерактивный терминал")
    os.umask(0o077)
    enroll()
