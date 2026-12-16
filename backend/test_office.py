"""Offline, generated OOXML fixtures. No Office suite or binary test files."""

import io
import subprocess
import unittest
import zipfile
from unittest.mock import patch

from fastapi import HTTPException

import spaces


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
X = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
P = "http://schemas.openxmlformats.org/package/2006/relationships"
C = "http://schemas.openxmlformats.org/package/2006/content-types"


def archive(parts, compression=zipfile.ZIP_DEFLATED):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression) as z:
        for name, value in parts.items():
            z.writestr(name, value)
    return stream.getvalue()


def package(main, types):
    overrides = "".join(
        f'<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>'
        for path, kind in types.items()
    )
    return {
        "[Content_Types].xml": (
            f'<Types xmlns="{C}"><Default Extension="xml" ContentType="application/xml"/>'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            f"{overrides}</Types>"
        ),
        "_rels/.rels": (
            f'<Relationships xmlns="{P}"><Relationship Id="r1" Type="{R}/officeDocument" '
            f'Target="{main}"/></Relationships>'
        ),
    }


def docx(body=""):
    path = "word/document.xml"
    parts = package(path, {path: "wordprocessingml.document.main"})
    parts[path] = f'<w:document xmlns:w="{W}"><w:body>{body}</w:body></w:document>'
    return parts


def xlsx(rows="", shared="Text"):
    book = "xl/workbook.xml"
    first = "xl/worksheets/sheet1.xml"
    second = "xl/worksheets/sheet2.xml"
    strings = "xl/sharedStrings.xml"
    parts = package(
        book,
        {
            book: "spreadsheetml.sheet.main",
            first: "spreadsheetml.worksheet",
            second: "spreadsheetml.worksheet",
            strings: "spreadsheetml.sharedStrings",
        },
    )
    parts[book] = (
        f'<workbook xmlns="{X}" xmlns:r="{R}"><sheets>'
        '<sheet name="Start" sheetId="2" r:id="s2"/>'
        '<sheet name="Totals" sheetId="1" r:id="s1"/></sheets></workbook>'
    )
    parts["xl/_rels/workbook.xml.rels"] = (
        f'<Relationships xmlns="{P}">'
        f'<Relationship Id="s1" Type="{R}/worksheet" Target="/xl/worksheets/sheet1.xml"/>'
        f'<Relationship Id="s2" Type="{R}/worksheet" Target="worksheets/sheet2.xml"/>'
        f'<Relationship Id="ss" Type="{R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>'
    )
    parts[strings] = (
        f'<sst xmlns="{X}"><si><r><t>{shared}</t></r><r><t>!</t></r></si></sst>'
    )
    parts[first] = f'<worksheet xmlns="{X}"><sheetData>{rows}</sheetData></worksheet>'
    parts[second] = (
        f'<worksheet xmlns="{X}"><sheetData><row><c t="b"><v>1</v></c></row></sheetData></worksheet>'
    )
    return parts


class OfficeTests(unittest.TestCase):
    def rejected(self, ext, data, code=422):
        with self.assertRaises(HTTPException) as exc:
            spaces.extract("File." + ext, data)
        self.assertEqual(exc.exception.status_code, code)

    def test_word(self):
        body = (
            "<w:p><w:r><w:t>Plan</w:t><w:tab/><w:t>A</w:t><w:br/><w:t>Day &amp; night</w:t></w:r></w:p>"
            "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc>"
            "<w:tc><w:p><w:r><w:t>Price</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
            "<w:p><w:r><w:t>End</w:t></w:r></w:p>"
        )
        self.assertEqual(
            spaces.extract("Plan.DOCX", archive(docx(body))).strip(),
            "Plan\tA\nDay & night\nItem\tPrice\nEnd",
        )

    def test_excel(self):
        rows = (
            '<row r="1"><c r="A1" t="s"><v>0</v></c>'
            '<c r="C1" t="inlineStr"><is><t>Price</t></is></c></row>'
            '<row r="2"><c r="B2"><v>45.25</v></c>'
            '<c r="C2"><f>SUM(B1:B2)</f><v>99999</v></c></row>'
        )
        self.assertEqual(
            spaces.extract("Invoice.XLSX", archive(xlsx(rows))),
            "Sheet: Start\nTRUE\nSheet: Totals\nText!\t\tPrice\n\t45.25\t[formula]\n",
        )

    def test_json_utf8(self):
        source = '{\r\n  "house": 1.200, "code": "=1+1"\r\n}'
        self.assertEqual(
            spaces.extract("File.JSON", source.encode("utf-8-sig")),
            source.replace("\r\n", "\n"),
        )
        for invalid in (
            b"NaN",
            b"Infinity",
            b"{",
            b"[] []",
            b'"\xff"',
            b"[" * 5000 + b"]" * 5000,
        ):
            self.rejected("json", invalid)

    def test_reject_mismatch_and_size(self):
        self.rejected("xlsx", archive(docx()))
        self.rejected("docx", archive(xlsx()))
        self.rejected("docx", b"not a document")
        self.rejected("xlsx", b"PK\x03\x04")
        self.rejected("docm", archive(docx()))
        self.rejected("xlsm", archive(xlsx()))
        self.rejected("xlsx", b"x" * (spaces.MAX_BYTES + 1), 413)
        self.rejected("docx", b"", 413)

    def test_office_active_parts(self):
        for name, payload in [
            ("word/vbaProject.bin", b"unsupported"),
            ("word/embeddings/object.bin", b"unsupported"),
            ("word/activeX/activeX1.xml", "<control/>"),
            (
                "word/footer1.xml",
                f'<w:ftr xmlns:w="{W}"><w:instrText>FIELD</w:instrText></w:ftr>',
            ),
            (
                "word/_rels/document.xml.rels",
                f'<Relationships xmlns="{P}"><Relationship Id="a" Type="{R}/image" TargetMode="External" Target="https://example.invalid/a.png"/></Relationships>',
            ),
            ("word/header1.xml", "<!DOCTYPE header><header/>"),
            ("word/settings.xml", '<?xml-stylesheet type="text/xsl"?><settings/>'),
        ]:
            with self.subTest(name=name):
                self.rejected("docx", archive({**docx(), name: payload}))
        parts = docx()
        parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(
            "document.main", "document.macroEnabled.main"
        )
        self.rejected("docx", archive(parts))
        for formula in (
            "HYPERLINK(A1)",
            "[1]Sheet!A1",
            "WEBSERVICE(A1)",
            "NAME|REFERENCE!A1",
        ):
            self.rejected("xlsx", archive(xlsx(f"<row><c><f>{formula}</f></c></row>")))
        self.rejected(
            "xlsx",
            archive(
                {**xlsx(), "xl/externalLinks/externalLink1.xml": "<externalLink/>"}
            ),
        )

    def test_package_limits(self):
        for key in ("../word/document.xml", "word\\document.xml", "word/DOCUMENT.XML"):
            self.rejected("docx", archive({**docx(), key: "<test/>"}))
        parts = docx()
        parts.update(
            {f"word/header{i}.xml": "<header/>" for i in range(spaces.MAX_PARTS)}
        )
        self.rejected("docx", archive(parts))
        self.rejected("docx", archive(docx("<a>" * 70 + "</a>" * 70)))
        self.rejected("docx", archive(docx(" " * 500000)))
        self.rejected(
            "docx", archive(docx(" " * spaces.MAX_PART_BYTES), zipfile.ZIP_STORED)
        )
        self.rejected("docx", archive(docx("<w:tr/>" * (spaces.MAX_ROWS + 1))))

    def test_table_bounds(self):
        for rows in (
            '<row r="2001"/>',
            '<row><c r="XFD1"/></row>',
            '<row><c t="s"><v>-1</v></c></row>',
            '<row><c t="s"><v>2</v></c></row>',
            "<row/>" * spaces.MAX_ROWS,
        ):
            self.rejected("xlsx", archive(xlsx(rows), zipfile.ZIP_STORED))
        row = "<row>" + '<c t="s"><v>0</v></c>' * 100 + "</row>"
        data = archive(xlsx(row, "a" * 2000), zipfile.ZIP_STORED)
        self.assertEqual(len(spaces.extract("Sheet.xlsx", data)), spaces.MAX_TEXT)
        self.rejected("xlsx", archive(xlsx(row * 251), zipfile.ZIP_STORED))
        self.rejected(
            "xlsx",
            archive(
                xlsx(row + '<row><c r="XFD2"/></row>', "a" * 2000), zipfile.ZIP_STORED
            ),
        )

    def test_worker_limits(self):
        with spaces.PARSER_SLOT:
            self.rejected("xlsx", b"busy", 429)
        with patch.object(
            subprocess, "run", side_effect=subprocess.TimeoutExpired("worker", 8)
        ):
            self.rejected("docx", archive(docx()))
        self.assertEqual(spaces.extract("ok.json", b"null"), "null")


if __name__ == "__main__":
    unittest.main()
