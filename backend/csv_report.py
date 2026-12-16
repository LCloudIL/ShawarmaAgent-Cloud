"""Fixed offline recipe for gVisor. No assistant- or document-generated code."""

import csv
import io
import re
from decimal import Decimal, localcontext
from pathlib import Path


def summary(text):
    if len(text.encode()) > 65536:
        raise ValueError()
    # Reject ambiguous separators or inconsistent row lengths rather than guessing totals.
    choices = []
    for sep in [";", ",", "\t"]:
        try:
            rows = [
                r
                for r in csv.reader(
                    io.StringIO(text, newline=""), delimiter=sep, strict=True
                )
                if r
            ]
        except csv.Error:
            continue
        if (
            2 <= len(rows) <= 2001
            and 2 <= len(rows[0]) <= 64
            and all(len(r) == len(rows[0]) for r in rows)
        ):
            choices.append(rows)
    if len(choices) != 1:
        raise ValueError()
    header, *rows = choices[0]
    if not all(h.strip() and h.strip().isprintable() and len(h) <= 80 for h in header):
        raise ValueError()
    result = [
        "CSV summary",
        f"Rows without the header: {len(rows)}",
        "Numbers: up to 18 digits in the integer part, up to 6 after a comma or point. Empty fields are excluded.",
        "",
    ]
    with localcontext() as ctx:
        ctx.prec = 40
        for i, h in enumerate(header):
            col = [r[i].strip() for r in rows if r[i].strip()]
            result.append(f"{i+1}. {h.strip()} · filled {len(col)} of {len(rows)}")
            if not col or not all(
                re.fullmatch(r"[+-]?[0-9]{1,18}(?:[.,][0-9]{1,6})?", x) for x in col
            ):
                result.append(
                    "   Non-numeric, mixed, or empty column — no calculation."
                )
                continue
            vals = [Decimal(x.replace(",", ".")) for x in col]
            total = sum(vals)
            result.append(
                f"   Sum: {total:f} · mean: {total/len(vals):.4f} · min: {min(vals):f} · max: {max(vals):f}"
            )
    return "\n".join(result) + "\n"


if __name__ == "__main__":
    try:
        report = summary(Path("input.csv").read_text(encoding="utf-8-sig"))
        Path("summary.txt").write_text(report, encoding="utf-8")
    except (ValueError, csv.Error, ArithmeticError):
        raise SystemExit(2)
