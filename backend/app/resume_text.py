"""Extract resume text in a short-lived process. Files and extracted text stay in memory."""
import io
import re
import sys
from zipfile import ZipFile

MAX_BYTES = 2 * 1024 * 1024
MAX_CHARS = 16000
PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TXT = "text/plain"
FALLBACK = "Не удалось извлечь текст. Вставьте его вручную. Для сканов OCR не используется."


def redact(text: str) -> str:
    text = re.sub(r"(?im)^[ \t]*(?:контакты?|телефон|мобильный|телеграм|telegram|e-?mail|почта|адрес проживания|домашний адрес)\s*[:：][^\n]*", "", text)
    text = re.sub(r"(?i)\b[\w.+-]+@[\w.-]+\.[\w-]+|(?:https?://|www\.|t\.me/)\S+|(?<!\w)@[\w.]+", "", text)
    return re.sub(r"(?<!\w)(?:\+?\d[\s().-]*){9,14}\d(?!\w)", "", text).strip()


def extract(data: bytes, kind: str) -> str:
    if not data or len(data) > MAX_BYTES:
        raise ValueError("Размер файла должен быть от 1 байта до 2 МБ.")
    if kind == TXT:
        encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
        text = data.decode(encoding)
        if "\0" in text:
            raise ValueError(FALLBACK)
    elif kind == DOCX:
        from defusedxml.ElementTree import fromstring
        with ZipFile(io.BytesIO(data)) as archive:
            info = archive.getinfo("word/document.xml")
            if info.file_size > 4 * MAX_BYTES:
                raise ValueError("Документ слишком большой. Вставьте нужный фрагмент вручную.")
            xml = fromstring(archive.read(info))
        ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        text = "\n".join("".join(node.text or "" for node in p.iter(ns + "t")) for p in xml.iter(ns + "p"))
    elif kind == PDF:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted or len(reader.pages) > 30:
            raise ValueError("PDF защищён или содержит более 30 страниц. Вставьте текст вручную.")
        text = ""
        for page in reader.pages:
            text += (page.extract_text() or "") + "\n"
            if len(text) > MAX_CHARS:
                break
    else:
        raise ValueError("Выберите PDF, DOCX или TXT.")
    if len(text.strip()) > MAX_CHARS:
        raise ValueError("Оставьте до 16 000 символов и вставьте текст вручную.")
    text = redact(text)
    if not text:
        raise ValueError(FALLBACK)
    return text


if __name__ == "__main__":
    if sys.platform.startswith("linux"):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (256 << 20, 256 << 20))
    try:
        result = extract(sys.stdin.buffer.read(MAX_BYTES + 1), sys.argv[1])
    except Exception:
        sys.exit(1)
    sys.stdout.buffer.write(result.encode("utf-8"))
