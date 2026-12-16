"""Owner-only local OCR previews. No writes to chats, files or provider APIs."""

import asyncio
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
from threading import BoundedSemaphore
from typing import Literal, Optional

if __name__ != "__main__":
    from fastapi import APIRouter, Depends, HTTPException, Query, Request
    from starlette.concurrency import run_in_threadpool
    import spaces

LANGS = {"ru": "rus", "uk": "ukr", "en": "eng", "mixed": "rus+ukr+eng"}
FORMATS = {
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/webp": "WEBP",
    "application/pdf": "PDF",
}
MAX_BYTES = 5 * 1024**2
MAX_TEXT = 100_000
MAX_PAGES = 5
SLOT = BoundedSemaphore(1)
TOOL_PATH = "/usr/bin:/bin"
SCRIPT = Path(__file__).resolve()


def _tool(args, timeout, *, capture=False, stdin=None):
    return subprocess.run(
        args,
        stdin=stdin or subprocess.DEVNULL,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=timeout,
        check=True,
    ).stdout


def _image(kind):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 16_000_000
    with Image.open("source", formats=[kind]) as original:
        if (
            original.format != kind
            or max(original.size) > 8000
            or original.width * original.height > Image.MAX_IMAGE_PIXELS
            or getattr(original, "n_frames", 1) != 1
            or getattr(original, "is_animated", False)
        ):
            raise ValueError
        original.verify()
    with Image.open("source", formats=[kind]) as original:
        image = ImageOps.exif_transpose(original)
        if "A" in image.getbands() or "transparency" in image.info:
            rgba = image.convert("RGBA")
            image = Image.new("L", rgba.size, 255)
            image.paste(rgba.convert("L"), mask=rgba.getchannel("A"))
        else:
            image = image.convert("L")
        image.thumbnail((3200, 3200))
        # Raw, one-frame grayscale only. Never pass the uploaded file to Tesseract.
        image.save("page.pgm", format="PPM")


def _pdf_pages():
    # Apply exactly the spaces PDF policy (strict pypdf, active content,
    # encryption and 100-page cap) before Poppler sees the document. Discard
    # text layers: only pixels should contribute to this preview.
    with open("source", "rb") as src:
        _tool(
            [sys.executable, "-I", "-B", str(SCRIPT.with_name("spaces.py")), "pdf"],
            8,
            stdin=src,
        )
    info = _tool(["pdfinfo", "source"], 5, capture=True)
    counts = re.findall(rb"^Pages:[ \t]*([0-9]{1,3})[ \t]*$", info, re.M)
    if (
        len(counts) != 1
        or not 1 <= int(counts[0]) <= 100
        or not re.search(rb"^Encrypted:\s+no\s*$", info, re.M)
    ):
        raise ValueError
    return int(counts[0])


def _worker(kind, lang, first, last):
    import resource

    for limit, value in (
        (resource.RLIMIT_AS, 512 * 1024**2),
        (resource.RLIMIT_CPU, 16),
        (resource.RLIMIT_FSIZE, 12 * 1024**2),
        (resource.RLIMIT_NOFILE, 64),
        (resource.RLIMIT_CORE, 0),
    ):
        resource.setrlimit(limit, (value, value))
    if kind == "PDF":
        total = _pdf_pages()
        if last == 0:  # internal folder rule only; HTTP requires last >= 1
            last = min(total, MAX_PAGES)
        if last > total:
            sys.exit(3)
    else:
        total = 1
        _image(kind)
    models = _tool(["tesseract", "--list-langs"], 4, capture=True).decode().splitlines()
    if not set(lang.split("+")).issubset(models):
        sys.exit(4)
    chunks = []
    empty = []
    for n in range(first, last + 1):
        if kind == "PDF":
            _tool(
                [
                    "pdftoppm",
                    "-f",
                    str(n),
                    "-l",
                    str(n),
                    "-singlefile",
                    "-scale-to",
                    "2600",
                    "-gray",
                    "source",
                    "page",
                ],
                10,
            )
        _tool(["tesseract", "page.pgm", "out", "-l", lang, "--dpi", "300"], 20)
        with open("out.txt", encoding="utf-8") as handle:
            raw = handle.read(MAX_TEXT + 2)
            if len(raw) > MAX_TEXT + 1:
                sys.exit(5)
            page = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", raw).strip()
        if not page:
            empty.append(n)
        chunks.append(page)
        if len("\n\n".join(chunks)) > MAX_TEXT:
            sys.exit(5)
        Path("page.pgm").unlink()
        Path("out.txt").unlink()
    result = dict(
        text="\n\n".join(chunks), pages=total, first=first, last=last, empty=empty
    )
    Path("preview.json").write_text(
        json.dumps(result, ensure_ascii=False), encoding="utf-8"
    )


if __name__ == "__main__":
    try:
        _worker(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]))
    except FileNotFoundError:
        sys.exit(4)
    except subprocess.TimeoutExpired:
        sys.exit(6)
    except Exception:
        sys.exit(2)
    sys.exit(0)


def _preview(data, kind, lang, first, last):
    if not 0 < len(data) <= MAX_BYTES:
        raise HTTPException(413, "A non-empty file up to 5 MiB is required")
    if kind != "PDF" and last != 1:
        raise HTTPException(422, "For an image, choose page 1")
    with tempfile.TemporaryDirectory(prefix="ocr-") as tmp:
        directory = Path(tmp)
        (directory / "source").write_bytes(data)
        env = {
            "PATH": TOOL_PATH,
            "HOME": tmp,
            "TMPDIR": tmp,
            "LC_ALL": "C.UTF-8",
            "OMP_THREAD_LIMIT": "1",
        }
        with subprocess.Popen(
            [
                sys.executable,
                "-I",
                "-B",
                str(SCRIPT),
                kind,
                LANGS[lang],
                str(first),
                str(last),
            ],
            cwd=tmp,
            env=env,
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ) as proc:
            try:
                code = proc.wait(timeout=60)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                code = 6
        if code == 3:
            raise HTTPException(422, "The PDF has fewer pages. Reduce the range.")
        if code == 4:
            raise HTTPException(
                503,
                "The recognition components or the selected language are not installed on the server",
            )
        if code == 5:
            raise HTTPException(
                422, "The result is longer than 100,000 characters. Choose fewer pages."
            )
        if code == 6:
            raise HTTPException(
                504,
                "Processing time exceeded. Try a single page or a smaller file.",
            )
        if code:
            raise HTTPException(
                422,
                (
                    "A valid PDF of up to 100 pages without a password, links, or active content is required"
                    if kind == "PDF"
                    else "A static PNG, JPEG, or WebP up to 16 MP and 8000 pixels per side is required"
                ),
            )
        return json.loads((directory / "preview.json").read_text(encoding="utf-8"))


async def _upload(request):
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "The file is larger than 5 MiB")
        data.extend(chunk)
    return data


def init(c):
    pass  # No persistence. Explicit save is a normal spaces TXT upload.


def install(app, db, owner):
    api = APIRouter(prefix="/api/ocr", dependencies=[Depends(owner)])

    def stored(cid, fid):
        with db.connect() as c:
            row = spaces.query(
                c,
                "SELECT name,body FROM space_files WHERE chat_id=:cid AND id=:fid",
                cid=cid,
                fid=fid,
            ).first()
            if not row:
                raise HTTPException(404, "File not found in this chat")
            if not row.name.lower().endswith(".pdf"):
                raise HTTPException(415, "Choose a PDF from the chat files")
            return row.body

    def options(
        language: Literal["ru", "uk", "en", "mixed"] = "mixed",
        first: int = Query(1, ge=1, le=100),
        last: Optional[int] = Query(None, ge=1, le=100),
    ):
        last = last if last is not None else first
        if not 0 <= last - first < MAX_PAGES:
            raise HTTPException(422, "Choose 1 to 5 consecutive pages")
        if not SLOT.acquire(blocking=False):
            raise HTTPException(429, "Recognition is already in progress. Try again later.")
        try:
            yield language, first, last
        finally:
            SLOT.release()

    @api.post("")
    async def upload(request: Request, opts=Depends(options)):
        kind = FORMATS.get(
            request.headers.get("content-type", "").split(";")[0].strip().lower()
        )
        if not kind:
            raise HTTPException(415, "Choose a PDF, PNG, JPEG, or WebP")
        try:
            data = await asyncio.wait_for(_upload(request), timeout=30)
        except asyncio.TimeoutError:
            raise HTTPException(408, "File upload timed out") from None
        return await run_in_threadpool(_preview, data, kind, *opts)

    @api.post("/chats/{cid}/files/{fid}")
    def existing(cid: str, fid: str, opts=Depends(options)):
        return _preview(stored(cid, fid), "PDF", *opts)

    app.include_router(api)
