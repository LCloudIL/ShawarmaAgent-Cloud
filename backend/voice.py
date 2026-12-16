"""Voice Mode backend: encrypted ASR (Whisper/Groq/Deepgram) & TTS (OpenAI/ElevenLabs)."""

from __future__ import annotations

from typing import Literal, Optional

import httpx
from fastapi import Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

if __package__:
    from . import provider_vault
else:
    import provider_vault


def _q(c, sql, **params):
    return c.execute(text(sql), params)


_ASR_DEFAULTS = {
    "openai": ("https://api.openai.com/v1/audio/transcriptions", "whisper-1"),
    "groq": ("https://api.groq.com/openai/v1/audio/transcriptions", "whisper-large-v3-turbo"),
    "deepgram": ("https://api.deepgram.com/v1/listen", "nova-2"),
    "custom": ("", "whisper-1"),
}
_TTS_DEFAULTS = {
    "openai": ("https://api.openai.com/v1/audio/speech", "gpt-4o-mini-tts", "alloy"),
    "elevenlabs": ("https://api.elevenlabs.io/v1/text-to-speech", "eleven_multilingual_v2", "21m00Tcm4TlvDq8ikWAM"),
    "browser": ("", "browser", "default"),
    "custom": ("", "tts-1", "alloy"),
}


def init(c):
    _q(
        c,
        """CREATE TABLE IF NOT EXISTS voice_config (
            id integer PRIMARY KEY CHECK (id = 1),
            asr_provider text NOT NULL DEFAULT 'openai',
            asr_base_url text NOT NULL DEFAULT '',
            asr_model text NOT NULL DEFAULT 'whisper-1',
            asr_key_enc text NOT NULL DEFAULT '',
            asr_language text NOT NULL DEFAULT 'ru',
            tts_provider text NOT NULL DEFAULT 'browser',
            tts_base_url text NOT NULL DEFAULT '',
            tts_model text NOT NULL DEFAULT 'gpt-4o-mini-tts',
            tts_voice text NOT NULL DEFAULT 'alloy',
            tts_key_enc text NOT NULL DEFAULT '',
            auto_speak boolean NOT NULL DEFAULT true,
            vad_silence_ms integer NOT NULL DEFAULT 1400,
            updated timestamptz NOT NULL DEFAULT now()
        )""",
    )


def _get_raw(c) -> dict:
    row = _q(c, "SELECT * FROM voice_config WHERE id=1").first()
    if not row:
        return {
            "asr_provider": "openai",
            "asr_base_url": "",
            "asr_model": "whisper-1",
            "asr_key_enc": "",
            "asr_language": "ru",
            "tts_provider": "browser",
            "tts_base_url": "",
            "tts_model": "gpt-4o-mini-tts",
            "tts_voice": "alloy",
            "tts_key_enc": "",
            "auto_speak": True,
            "vad_silence_ms": 1400,
        }
    return dict(row._mapping)


def _mask(enc: str) -> str:
    if not enc:
        return ""
    try:
        plain = provider_vault.decrypt_secret(enc)
        return plain[:4] + "••••" + plain[-4:] if len(plain) > 10 else "••••••"
    except Exception:
        return "••••••"


def _public(raw: dict) -> dict:
    return {
        "asr_provider": raw["asr_provider"],
        "asr_base_url": raw["asr_base_url"],
        "asr_model": raw["asr_model"],
        "asr_has_key": bool(raw["asr_key_enc"]),
        "asr_key_masked": _mask(raw["asr_key_enc"]),
        "asr_language": raw["asr_language"],
        "tts_provider": raw["tts_provider"],
        "tts_base_url": raw["tts_base_url"],
        "tts_model": raw["tts_model"],
        "tts_voice": raw["tts_voice"],
        "tts_has_key": bool(raw["tts_key_enc"]),
        "tts_key_masked": _mask(raw["tts_key_enc"]),
        "auto_speak": bool(raw["auto_speak"]),
        "vad_silence_ms": int(raw["vad_silence_ms"]),
    }


class VoiceConfigPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    asr_provider: Literal["openai", "groq", "deepgram", "custom"] = "openai"
    asr_base_url: str = Field(default="", max_length=300)
    asr_model: str = Field(default="whisper-1", max_length=120)
    asr_api_key: Optional[str] = Field(default=None, max_length=512)
    asr_language: str = Field(default="ru", max_length=16)
    tts_provider: Literal["openai", "elevenlabs", "browser", "custom"] = "browser"
    tts_base_url: str = Field(default="", max_length=300)
    tts_model: str = Field(default="gpt-4o-mini-tts", max_length=120)
    tts_voice: str = Field(default="alloy", max_length=120)
    tts_api_key: Optional[str] = Field(default=None, max_length=512)
    auto_speak: bool = True
    vad_silence_ms: int = Field(default=1400, ge=500, le=5000)


class SpeakPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=4096)
    voice: Optional[str] = Field(default=None, max_length=120)


def _resolve_key(c, raw: dict, which: str) -> str:
    enc = raw.get(f"{which}_key_enc") or ""
    if enc:
        return provider_vault.decrypt_secret(enc)
    # Reuse matching OpenAI key from provider_vault if user didn't paste a duplicate
    prov = raw.get(f"{which}_provider")
    if prov == "openai":
        for item in provider_vault.list_public(c):
            if item["kind"] == "openai" and not item.get("base_url"):
                full = provider_vault.get_decrypted(c, item["id"])
                if full and full.get("api_key"):
                    return full["api_key"]
    return ""


def transcribe_bytes(c, audio_bytes: bytes, filename: str, content_type: str) -> str:
    raw = _get_raw(c)
    prov = raw["asr_provider"]
    key = _resolve_key(c, raw, "asr")
    if not key:
        raise HTTPException(
            422,
            "Не указан API-ключ для распознавания речи (ASR). Откройте Настройки → Голосовой режим.",
        )
    default_url, default_model = _ASR_DEFAULTS.get(prov, _ASR_DEFAULTS["openai"])
    url = (raw["asr_base_url"] or default_url).strip()
    if not url:
        raise HTTPException(422, "Укажите URL для кастомного ASR-провайдера.")
    model = (raw["asr_model"] or default_model).strip()
    lang = (raw["asr_language"] or "ru").strip()

    try:
        if prov == "deepgram":
            r = httpx.post(
                url,
                params={"model": model, "language": lang, "smart_format": "true"},
                headers={"Authorization": "Token " + key, "Content-Type": content_type or "audio/webm"},
                content=audio_bytes,
                timeout=30.0,
            )
            r.raise_for_status()
            data = r.json()
            return (
                data["results"]["channels"][0]["alternatives"][0].get("transcript") or ""
            ).strip()
        r = httpx.post(
            url,
            headers={"Authorization": "Bearer " + key},
            data={"model": model, "language": lang},
            files={"file": (filename or "voice.webm", audio_bytes, content_type or "audio/webm")},
            timeout=30.0,
        )
        r.raise_for_status()
        data = r.json()
        return str(data.get("text") or "").strip()
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Ошибка ASR (HTTP {exc.response.status_code})")
    except Exception:
        raise HTTPException(502, "Не удалось распознать речь через ASR-провайдер.")


def synthesize_bytes(c, text_in: str, voice_override: Optional[str] = None) -> tuple[bytes, str]:
    raw = _get_raw(c)
    prov = raw["tts_provider"]
    if prov == "browser":
        raise HTTPException(422, "Выбран встроенный голос браузера (TTS на сервере отключён).")
    key = _resolve_key(c, raw, "tts")
    if not key:
        raise HTTPException(
            422,
            "Не указан API-ключ для озвучки (TTS). Откройте Настройки → Голосовой режим.",
        )
    default_url, default_model, default_voice = _TTS_DEFAULTS.get(prov, _TTS_DEFAULTS["openai"])
    url = (raw["tts_base_url"] or default_url).strip()
    model = (raw["tts_model"] or default_model).strip()
    voice = (voice_override or raw["tts_voice"] or default_voice).strip()
    try:
        if prov == "elevenlabs":
            endpoint = url.rstrip("/") + "/" + voice
            r = httpx.post(
                endpoint,
                headers={"xi-api-key": key, "Accept": "audio/mpeg"},
                json={"text": text_in, "model_id": model},
                timeout=30.0,
            )
            r.raise_for_status()
            return r.content, r.headers.get("content-type", "audio/mpeg")
        r = httpx.post(
            url,
            headers={"Authorization": "Bearer " + key},
            json={"model": model, "voice": voice, "input": text_in, "response_format": "mp3"},
            timeout=30.0,
        )
        r.raise_for_status()
        return r.content, r.headers.get("content-type", "audio/mpeg")
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Ошибка TTS (HTTP {exc.response.status_code})")
    except Exception:
        raise HTTPException(502, "Не удалось синтезировать речь через TTS-провайдер.")


def install(app, db, owner):
    @app.get("/api/voice/config")
    def api_get_config(auth=Depends(owner)):
        with db.connect() as c:
            return _public(_get_raw(c))

    @app.put("/api/voice/config")
    def api_put_config(data: VoiceConfigPayload, auth=Depends(owner)):
        with db.begin() as c:
            cur = _get_raw(c)
            asr_enc = (
                provider_vault.encrypt_secret(data.asr_api_key)
                if data.asr_api_key
                else ("" if data.asr_api_key == "" else cur["asr_key_enc"])
            )
            tts_enc = (
                provider_vault.encrypt_secret(data.tts_api_key)
                if data.tts_api_key
                else ("" if data.tts_api_key == "" else cur["tts_key_enc"])
            )
            _q(
                c,
                """INSERT INTO voice_config(
                    id,asr_provider,asr_base_url,asr_model,asr_key_enc,asr_language,
                    tts_provider,tts_base_url,tts_model,tts_voice,tts_key_enc,
                    auto_speak,vad_silence_ms,updated
                ) VALUES(1,:ap,:au,:am,:ak,:al,:tp,:tu,:tm,:tv,:tk,:as,:vad,now())
                ON CONFLICT(id) DO UPDATE SET
                    asr_provider=excluded.asr_provider, asr_base_url=excluded.asr_base_url,
                    asr_model=excluded.asr_model, asr_key_enc=excluded.asr_key_enc,
                    asr_language=excluded.asr_language, tts_provider=excluded.tts_provider,
                    tts_base_url=excluded.tts_base_url, tts_model=excluded.tts_model,
                    tts_voice=excluded.tts_voice, tts_key_enc=excluded.tts_key_enc,
                    auto_speak=excluded.auto_speak, vad_silence_ms=excluded.vad_silence_ms,
                    updated=now()""",
                ap=data.asr_provider,
                au=data.asr_base_url,
                am=data.asr_model,
                ak=asr_enc,
                al=data.asr_language,
                tp=data.tts_provider,
                tu=data.tts_base_url,
                tm=data.tts_model,
                tv=data.tts_voice,
                tk=tts_enc,
                **{"as": data.auto_speak},
                vad=data.vad_silence_ms,
            )
            return _public(_get_raw(c))

    @app.post("/api/voice/transcribe")
    async def api_transcribe(file: UploadFile = File(...), auth=Depends(owner)):
        audio = await file.read(16 * 1024 * 1024)
        if not audio:
            raise HTTPException(422, "Пустой аудиофайл.")
        with db.connect() as c:
            text_out = transcribe_bytes(
                c, audio, file.filename or "voice.webm", file.content_type or "audio/webm"
            )
        return {"text": text_out}

    @app.post("/api/voice/speak")
    def api_speak(data: SpeakPayload, auth=Depends(owner)):
        with db.connect() as c:
            audio, mime = synthesize_bytes(c, data.text, data.voice)
        return Response(content=audio, media_type=mime)
