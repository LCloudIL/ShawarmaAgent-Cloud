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
            "Scan the local file",
            image,
            "in Google Authenticator. Do not send the QR to anyone.",
        )
        if not factor.verify(
            getpass.getpass(
                "Enter the current six-digit code here, in the local terminal: "
            ).strip()
        ):
            raise SystemExit("The code was not confirmed. The key was not saved.")
        with (base / "owner_totp").open("x") as f:
            f.write(factor.secret)
        print(
            "Enrollment confirmed. Protect the local owner_totp file and make a separate encrypted copy."
        )
    finally:
        image.unlink(missing_ok=True)
        if not any(base.iterdir()):
            base.rmdir()


if __name__ == "__main__":
    if not sys.stdin.isatty():
        raise SystemExit("A trusted interactive terminal is required")
    os.umask(0o077)
    enroll()
