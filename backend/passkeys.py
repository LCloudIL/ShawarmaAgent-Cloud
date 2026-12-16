"""WebAuthn / FIDO2 Passkeys (Face ID / Touch ID) using cryptography (ES256 & RS256)."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import struct
import time
from typing import Optional
from uuid import uuid4

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from fastapi import Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text


def _q(c, sql, **params):
    return c.execute(text(sql), params)


# Fallback in-memory challenge store when Redis is unavailable (e.g., unit tests).
_CHALLENGES: dict[str, tuple[str, float]] = {}
_CHALLENGE_TTL = 300


def b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64u_decode(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode((s + pad).encode("ascii"))


def _cbor_decode_one(buf: bytes, offset: int = 0) -> tuple[object, int]:
    """Minimal deterministic CBOR decoder covering WebAuthn attestationObject & COSE_Key."""
    if offset >= len(buf):
        raise ValueError("Truncated CBOR")
    initial = buf[offset]
    major = initial >> 5
    ai = initial & 0x1F
    offset += 1

    def read_uint(a, off):
        if a < 24:
            return a, off
        if a == 24:
            return buf[off], off + 1
        if a == 25:
            return struct.unpack("!H", buf[off : off + 2])[0], off + 2
        if a == 26:
            return struct.unpack("!I", buf[off : off + 4])[0], off + 4
        if a == 27:
            return struct.unpack("!Q", buf[off : off + 8])[0], off + 8
        raise ValueError("Unsupported CBOR additional info")

    if major == 0:  # unsigned int
        return read_uint(ai, offset)
    if major == 1:  # negative int
        val, offset = read_uint(ai, offset)
        return -1 - val, offset
    if major == 2:  # byte string
        ln, offset = read_uint(ai, offset)
        return buf[offset : offset + ln], offset + ln
    if major == 3:  # text string
        ln, offset = read_uint(ai, offset)
        return buf[offset : offset + ln].decode("utf-8", errors="replace"), offset + ln
    if major == 4:  # array
        ln, offset = read_uint(ai, offset)
        arr = []
        for _ in range(ln):
            item, offset = _cbor_decode_one(buf, offset)
            arr.append(item)
        return arr, offset
    if major == 5:  # map
        ln, offset = read_uint(ai, offset)
        mp = {}
        for _ in range(ln):
            k, offset = _cbor_decode_one(buf, offset)
            v, offset = _cbor_decode_one(buf, offset)
            mp[k] = v
        return mp, offset
    if major == 6:  # tag
        _, offset = read_uint(ai, offset)
        return _cbor_decode_one(buf, offset)
    if major == 7:
        if ai == 20:
            return False, offset
        if ai == 21:
            return True, offset
        if ai in (22, 23):
            return None, offset
    raise ValueError("Unsupported CBOR major type")


def cose_to_public_key_pem(cose_key: dict) -> tuple[str, int]:
    """Convert a WebAuthn COSE_Key map (ES256 -7 or RS256 -257) into PEM + alg."""
    kty = cose_key.get(1)
    alg = int(cose_key.get(3) or -7)
    if kty == 2 and alg == -7:  # EC2 / P-256
        x = int.from_bytes(cose_key[-2], "big")
        y = int.from_bytes(cose_key[-3], "big")
        pub = ec.EllipticCurvePublicNumbers(x, y, ec.SECP256R1()).public_key()
    elif kty == 3 and alg == -257:  # RSA / RS256
        n = int.from_bytes(cose_key[-1], "big")
        e = int.from_bytes(cose_key[-2], "big")
        pub = rsa.RSAPublicNumbers(e, n).public_key()
    else:
        raise ValueError(f"Unsupported COSE key type/alg: {kty}/{alg}")
    pem = pub.public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode("ascii")
    return pem, alg


def parse_auth_data(auth_data: bytes) -> dict:
    if len(auth_data) < 37:
        raise ValueError("authenticatorData too short")
    rp_id_hash = auth_data[:32]
    flags = auth_data[32]
    sign_count = struct.unpack("!I", auth_data[33:37])[0]
    res = {
        "rp_id_hash": rp_id_hash,
        "flags": flags,
        "up": bool(flags & 0x01),
        "uv": bool(flags & 0x04),
        "at": bool(flags & 0x40),
        "sign_count": sign_count,
    }
    if res["at"] and len(auth_data) > 55:
        cred_len = struct.unpack("!H", auth_data[53:55])[0]
        cred_id = auth_data[55 : 55 + cred_len]
        cose_key, _ = _cbor_decode_one(auth_data, 55 + cred_len)
        res["credential_id"] = cred_id
        res["cose_key"] = cose_key
    return res


def verify_assertion_signature(
    public_key_pem: str,
    alg: int,
    auth_data: bytes,
    client_data_json: bytes,
    signature: bytes,
) -> bool:
    pub = serialization.load_pem_public_key(public_key_pem.encode("ascii"))
    signed = auth_data + hashlib.sha256(client_data_json).digest()
    try:
        if alg == -7:
            pub.verify(signature, signed, ec.ECDSA(hashes.SHA256()))
        elif alg == -257:
            pub.verify(signature, signed, padding.PKCS1v15(), hashes.SHA256())
        else:
            return False
        return True
    except InvalidSignature:
        return False


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS passkeys (
            id text PRIMARY KEY,
            credential_id text UNIQUE NOT NULL,
            public_key_pem text NOT NULL,
            alg integer NOT NULL DEFAULT -7,
            sign_count bigint NOT NULL DEFAULT 0,
            name text NOT NULL DEFAULT 'Face ID / Passkey',
            created_at timestamptz NOT NULL DEFAULT now(),
            last_used timestamptz
        )""",
    )


def _rp_id(request: Request) -> str:
    env_dom = (os.getenv("DOMAIN") or "").strip().split(":")[0]
    if env_dom:
        return env_dom
    host = (request.headers.get("host") or "localhost").split(":")[0]
    return host or "localhost"


def _expected_origin(request: Request) -> str:
    origin = request.headers.get("origin")
    if origin:
        return origin.rstrip("/")
    dom = _rp_id(request)
    scheme = "http" if dom in ("localhost", "127.0.0.1") else "https"
    return f"{scheme}://{dom}"


def _store_challenge(cache, kind: str, challenge_b64: str):
    key = f"webauthn:{kind}:{challenge_b64}"
    if cache is not None:
        try:
            cache.setex(key, _CHALLENGE_TTL, "1")
            return
        except Exception:
            pass
    now = time.time()
    for k in list(_CHALLENGES):
        if _CHALLENGES[k][1] < now:
            _CHALLENGES.pop(k, None)
    _CHALLENGES[key] = ("1", now + _CHALLENGE_TTL)


def _consume_challenge(cache, kind: str, challenge_b64: str) -> bool:
    key = f"webauthn:{kind}:{challenge_b64}"
    if cache is not None:
        try:
            val = cache.get(key)
            if val:
                cache.delete(key)
                return True
            return False
        except Exception:
            pass
    item = _CHALLENGES.pop(key, None)
    return bool(item and item[1] >= time.time())


class RegisterVerifyPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(default="iPhone Face ID", min_length=1, max_length=64)
    credential_id: str = Field(min_length=8, max_length=512)
    client_data_json: str = Field(min_length=8, max_length=4096)
    attestation_object: Optional[str] = Field(default=None, max_length=16000)
    public_key_spki: Optional[str] = Field(default=None, max_length=4096)
    alg: int = -7


class LoginVerifyPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credential_id: str = Field(min_length=8, max_length=512)
    client_data_json: str = Field(min_length=8, max_length=4096)
    authenticator_data: str = Field(min_length=8, max_length=4096)
    signature: str = Field(min_length=8, max_length=4096)
    remember: bool = True


def install(app, db, owner, *, cache=None, issue_session=None):
    @app.get("/api/auth/passkeys/available")
    def api_available():
        with db.connect() as c:
            count = _q(c, "SELECT count(*) FROM passkeys").scalar_one()
        return {"available": count > 0, "count": int(count)}

    @app.get("/api/auth/passkeys")
    def api_list(auth=Depends(owner)):
        with db.connect() as c:
            rows = _q(
                c,
                "SELECT id,name,alg,sign_count,created_at,last_used FROM passkeys ORDER BY created_at DESC",
            ).all()
            return {
                "passkeys": [
                    {
                        "id": r.id,
                        "name": r.name,
                        "alg": r.alg,
                        "sign_count": int(r.sign_count),
                        "created_at": r.created_at.isoformat() if r.created_at else None,
                        "last_used": r.last_used.isoformat() if r.last_used else None,
                    }
                    for r in rows
                ]
            }

    @app.post("/api/auth/passkeys/register/options")
    def api_register_options(request: Request, auth=Depends(owner)):
        challenge = b64u_encode(secrets.token_bytes(32))
        _store_challenge(cache, "reg", challenge)
        rp_id = _rp_id(request)
        with db.connect() as c:
            existing = [
                {"type": "public-key", "id": r.credential_id}
                for r in _q(c, "SELECT credential_id FROM passkeys").all()
            ]
        return {
            "challenge": challenge,
            "rp": {"name": "ShawarmaAgentCLOUD", "id": rp_id},
            "user": {
                "id": b64u_encode(b"shawarma-owner"),
                "name": f"owner@{rp_id}",
                "displayName": "Владелец ShawarmaAgent",
            },
            "pubKeyCredParams": [
                {"type": "public-key", "alg": -7},
                {"type": "public-key", "alg": -257},
            ],
            "timeout": 60000,
            "attestation": "none",
            "authenticatorSelection": {
                "residentKey": "preferred",
                "userVerification": "preferred",
            },
            "excludeCredentials": existing,
        }

    @app.post("/api/auth/passkeys/register/verify")
    def api_register_verify(data: RegisterVerifyPayload, request: Request, auth=Depends(owner)):
        try:
            cd_bytes = b64u_decode(data.client_data_json)
            cd = json.loads(cd_bytes.decode("utf-8"))
        except Exception:
            raise HTTPException(422, "Некорректные данные clientDataJSON.")
        if cd.get("type") != "webauthn.create":
            raise HTTPException(422, "Неверный тип WebAuthn-операции.")
        if not _consume_challenge(cache, "reg", str(cd.get("challenge") or "")):
            raise HTTPException(400, "Истёк challenge регистрации. Попробуйте снова.")
        if str(cd.get("origin") or "").rstrip("/") != _expected_origin(request):
            raise HTTPException(403, "Несовпадение домена (origin).")

        pem = ""
        alg = data.alg
        sign_count = 0
        cred_id = data.credential_id
        if data.attestation_object:
            try:
                att_obj, _ = _cbor_decode_one(b64u_decode(data.attestation_object), 0)
                parsed = parse_auth_data(att_obj["authData"])
                expected_rp_hash = hashlib.sha256(_rp_id(request).encode("utf-8")).digest()
                if parsed["rp_id_hash"] != expected_rp_hash:
                    raise HTTPException(403, "Несовпадение RP ID.")
                if not parsed["up"]:
                    raise HTTPException(400, "Не подтверждено присутствие пользователя.")
                pem, alg = cose_to_public_key_pem(parsed["cose_key"])
                sign_count = parsed["sign_count"]
                cred_id = b64u_encode(parsed["credential_id"])
            except HTTPException:
                raise
            except Exception:
                raise HTTPException(422, "Не удалось разобрать attestationObject ключа.")
        elif data.public_key_spki:
            try:
                pub = serialization.load_der_public_key(b64u_decode(data.public_key_spki))
                pem = pub.public_bytes(
                    serialization.Encoding.PEM,
                    serialization.PublicFormat.SubjectPublicKeyInfo,
                ).decode("ascii")
            except Exception:
                raise HTTPException(422, "Некорректный открытый ключ SPKI.")
        else:
            raise HTTPException(422, "Требуется attestation_object или public_key_spki.")

        pid = uuid4().hex
        with db.begin() as c:
            _q(
                c,
                """INSERT INTO passkeys(id,credential_id,public_key_pem,alg,sign_count,name)
                VALUES(:id,:cid,:pem,:alg,:sc,:nm)""",
                id=pid,
                cid=cred_id,
                pem=pem,
                alg=alg,
                sc=sign_count,
                nm=data.name,
            )
        return {"ok": True, "id": pid, "name": data.name}

    @app.delete("/api/auth/passkeys/{pid}")
    def api_delete(pid: str, auth=Depends(owner)):
        with db.begin() as c:
            if not _q(c, "DELETE FROM passkeys WHERE id=:id", id=pid).rowcount:
                raise HTTPException(404, "Passkey не найден")
            return {"ok": True}

    @app.post("/api/auth/passkeys/login/options")
    def api_login_options(request: Request):
        challenge = b64u_encode(secrets.token_bytes(32))
        _store_challenge(cache, "auth", challenge)
        with db.connect() as c:
            creds = [
                {"type": "public-key", "id": r.credential_id}
                for r in _q(c, "SELECT credential_id FROM passkeys").all()
            ]
        if not creds:
            raise HTTPException(404, "Passkeys ещё не привязаны.")
        return {
            "challenge": challenge,
            "rpId": _rp_id(request),
            "timeout": 60000,
            "userVerification": "preferred",
            "allowCredentials": creds,
        }

    @app.post("/api/auth/passkeys/login/verify")
    def api_login_verify(data: LoginVerifyPayload, request: Request, response: Response):
        try:
            cd_bytes = b64u_decode(data.client_data_json)
            cd = json.loads(cd_bytes.decode("utf-8"))
            auth_data = b64u_decode(data.authenticator_data)
            signature = b64u_decode(data.signature)
        except Exception:
            raise HTTPException(401, "Некорректные данные Passkey.")
        if cd.get("type") != "webauthn.get":
            raise HTTPException(401, "Неверный тип WebAuthn-входа.")
        if not _consume_challenge(cache, "auth", str(cd.get("challenge") or "")):
            raise HTTPException(401, "Истёк challenge входа. Попробуйте снова.")
        if str(cd.get("origin") or "").rstrip("/") != _expected_origin(request):
            raise HTTPException(403, "Несовпадение домена (origin).")

        parsed = parse_auth_data(auth_data)
        expected_rp_hash = hashlib.sha256(_rp_id(request).encode("utf-8")).digest()
        if parsed["rp_id_hash"] != expected_rp_hash or not parsed["up"]:
            raise HTTPException(401, "Проверка подлинности устройства не пройдена.")

        with db.begin() as c:
            row = _q(
                c,
                "SELECT * FROM passkeys WHERE credential_id=:cid FOR UPDATE",
                cid=data.credential_id,
            ).first()
            if not row:
                raise HTTPException(401, "Неизвестный Passkey.")
            if not verify_assertion_signature(
                row.public_key_pem, int(row.alg), auth_data, cd_bytes, signature
            ):
                raise HTTPException(401, "Подпись Passkey недействительна.")
            # Anti-replay sign_count check (when authenticator uses a non-zero counter)
            if parsed["sign_count"] > 0 and parsed["sign_count"] <= int(row.sign_count):
                raise HTTPException(401, "Подозрение на повторное использование ключа.")
            _q(
                c,
                "UPDATE passkeys SET sign_count=:sc, last_used=now() WHERE id=:id",
                sc=max(int(row.sign_count), parsed["sign_count"]),
                id=row.id,
            )

        if issue_session is not None:
            issue_session(request, response, remember=data.remember)
        return {"ok": True}
