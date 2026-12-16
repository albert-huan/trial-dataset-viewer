"""Write tabular query results to a minimal, streaming XLSX workbook."""

from __future__ import annotations

import math
import re
import zipfile
from datetime import date, datetime, time
from xml.sax.saxutils import escape


MAX_ROWS_PER_SHEET = 1_048_576
MAX_COLUMNS = 16_384
MAX_CELL_TEXT = 32_767
INVALID_XML = re.compile("[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\uD800-\\uDFFF\\uFFFE\\uFFFF]")


def _text(value) -> str:
    if isinstance(value, (datetime, date, time)):
        value = value.isoformat(sep=" ") if isinstance(value, datetime) else value.isoformat()
    value = INVALID_XML.sub("\uFFFD", str(value))
    if len(value) > MAX_CELL_TEXT:
        raise ValueError(f"XLSX cannot store cell text longer than {MAX_CELL_TEXT} characters.")
    return value


def _cell_xml(reference: str, value) -> str:
    if value is None:
        return f'<c r="{reference}"/>'
    if isinstance(value, bool):
        return f'<c r="{reference}" t="b"><v>{1 if value else 0}</v></c>'
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return f'<c r="{reference}"/>'
        return f'<c r="{reference}"><v>{value!r}</v></c>'
    text = escape(_text(value))
    preserve = ' xml:space="preserve"' if text[:1].isspace() or text[-1:].isspace() else ""
    return f'<c r="{reference}" t="inlineStr"><is><t{preserve}>{text}</t></is></c>'


def _column_name(number: int) -> str:
    result = ""
    while number:
        number, remainder = divmod(number - 1, 26)
        result = chr(65 + remainder) + result
    return result


def _sheet_xml(archive: zipfile.ZipFile, name: str, headers, cursor, pending=None):
    with archive.open(name, "w") as output:
        output.write(b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
        output.write(b'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>')
        cells = "".join(_cell_xml(f"{_column_name(index)}1", title) for index, title in enumerate(headers, 1))
        output.write(f'<row r="1">{cells}</row>'.encode("utf-8"))
        row_number = 2
        while row_number <= MAX_ROWS_PER_SHEET:
            batch = [pending] if pending is not None else []
            pending = None
            batch.extend(cursor.fetchmany(min(2048 - len(batch), MAX_ROWS_PER_SHEET - row_number + 1)))
            if not batch:
                break
            for values in batch:
                cells = "".join(
                    _cell_xml(f"{_column_name(index)}{row_number}", value)
                    for index, value in enumerate(values, 1)
                )
                output.write(f'<row r="{row_number}">{cells}</row>'.encode("utf-8"))
                row_number += 1
        output.write(b"</sheetData></worksheet>")
    return row_number - 2, cursor.fetchone() if row_number > MAX_ROWS_PER_SHEET else None


def write_xlsx(path, headers, cursor):
    if not headers:
        raise ValueError("XLSX export requires at least one column.")
    if len(headers) > MAX_COLUMNS:
        raise ValueError(f"XLSX supports at most {MAX_COLUMNS} columns per sheet.")
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
        archive.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>''')
        sheets = []
        pending = None
        sheet_index = 1
        while True:
            sheet_name = "Data" if sheet_index == 1 else f"Data{sheet_index}"
            _, pending = _sheet_xml(
                archive, f"xl/worksheets/sheet{sheet_index}.xml", headers, cursor, pending,
            )
            sheets.append((sheet_name, sheet_index))
            if pending is None:
                break
            sheet_index += 1
        overrides = "".join(
            f'<Override PartName="/xl/worksheets/sheet{index}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            for _, index in sheets
        )
        archive.writestr("[Content_Types].xml", f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>{overrides}</Types>''')
        sheet_records = "".join(
            f'<sheet name="{name}" sheetId="{index}" r:id="rId{index}"/>'
            for name, index in sheets
        )
        archive.writestr("xl/workbook.xml", f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{sheet_records}</sheets></workbook>''')
        sheet_relationships = "".join(
            f'<Relationship Id="rId{index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{index}.xml"/>'
            for _, index in sheets
        )
        archive.writestr("xl/_rels/workbook.xml.rels", f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{sheet_relationships}</Relationships>''')
