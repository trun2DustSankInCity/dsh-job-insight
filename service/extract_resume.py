# -*- coding: utf-8 -*-
"""从上传的简历文件提取文本与版面布局坐标，输出到 stdout（UTF-8）。
用法：
  python extract_resume.py <file>          # 纯文本
  python extract_resume.py --json <file>   # JSON: {text, layout:{format, lines:[{page,x,y,x1,y1,size,bold,style,text}]}}
"""
import sys, os, json

def extract_plain(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        try:
            import pymupdf
            doc = pymupdf.open(path)
            parts = []
            for page in doc:
                parts.append(page.get_text("text") or "")
            return "\n".join(parts)
        except Exception:
            from pypdf import PdfReader
            reader = PdfReader(path)
            return "\n".join((page.extract_text() or "") for page in reader.pages)
    if ext == ".docx":
        import docx
        doc = docx.Document(path)
        parts = [p.text for p in doc.paragraphs if p.text and p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                cells = [c.text.strip() for c in row.cells if c.text and c.text.strip()]
                if cells:
                    parts.append(" | ".join(cells))
        return "\n".join(parts)
    if ext in (".txt", ".md", ".markdown", ".json"):
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            return f.read()
    raise ValueError("unsupported file type: " + ext)

def pdf_layout(path):
    import pymupdf
    doc = pymupdf.open(path)
    lines = []
    for pno, page in enumerate(doc, 1):
        d = page.get_text("dict")
        for block in d.get("blocks", []):
            if block.get("type") != 0:
                continue
            for ln in block.get("lines", []):
                spans = ln.get("spans", [])
                text = "".join(s.get("text", "") for s in spans).strip()
                if not text:
                    continue
                bbox = ln.get("bbox", [0, 0, 0, 0])
                size = max([s.get("size", 0) for s in spans] or [0])
                bold = any(bool(s.get("flags", 0) & 16) for s in spans)
                lines.append({
                    "page": pno,
                    "x": round(float(bbox[0]), 1),
                    "y": round(float(bbox[1]), 1),
                    "x1": round(float(bbox[2]), 1),
                    "y1": round(float(bbox[3]), 1),
                    "size": round(float(size), 1),
                    "bold": bool(bold),
                    "text": text[:500],
                })
    lines.sort(key=lambda l: (l["page"], round(l["y"] / 8) * 8, l["x"]))
    return {"format": "pdf", "lines": lines}

def docx_layout(path):
    import docx
    doc = docx.Document(path)
    lines = []
    y = 40
    for p in doc.paragraphs:
        t = (p.text or "").strip()
        if not t:
            continue
        style = ""
        try:
            style = p.style.name or ""
        except Exception:
            style = ""
        left = 0
        try:
            if p.paragraph_format.left_indent is not None:
                left = p.paragraph_format.left_indent.pt
        except Exception:
            left = 0
        size = 0
        try:
            for r in p.runs:
                if r.font.size is not None:
                    size = max(size, r.font.size.pt)
        except Exception:
            pass
        lines.append({
            "page": 1, "x": round(left, 1), "y": y, "x1": round(left + 460, 1), "y1": y + 14,
            "size": round(size, 1), "style": style, "text": t[:500],
        })
        y += 20
    for table in doc.tables:
        for ri, row in enumerate(table.rows):
            x = 0
            for cell in row.cells:
                t = (cell.text or "").strip()
                if t:
                    lines.append({
                        "page": 1, "x": round(x, 1), "y": y, "x1": round(x + 170, 1), "y1": y + 16,
                        "size": 0, "style": "Table", "table": True, "text": t[:400],
                    })
                x += 180
            y += 22
    return {"format": "docx", "lines": lines}

def text_layout(text):
    lines = []
    for i, ln in enumerate((text or "").replace("\r", "").split("\n")):
        if ln.strip():
            lines.append({"page": 1, "x": 0, "y": 20 + i * 18, "x1": 600, "y1": 34 + i * 18, "size": 0, "text": ln.strip()[:500]})
    return {"format": "text", "lines": lines}

def extract_layout(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        try:
            layout = pdf_layout(path)
            if layout["lines"]:
                text = "\n".join(l["text"] for l in layout["lines"])
                return text, layout
        except Exception:
            pass
        text = extract_plain(path)
        return text, text_layout(text)
    if ext == ".docx":
        try:
            layout = docx_layout(path)
            if layout["lines"]:
                text = "\n".join(l["text"] for l in layout["lines"])
                return text, layout
        except Exception:
            pass
        text = extract_plain(path)
        return text, text_layout(text)
    if ext in (".txt", ".md", ".markdown", ".json"):
        text = extract_plain(path)
        return text, text_layout(text)
    raise ValueError("unsupported file type: " + ext)

def main():
    args = sys.argv[1:]
    as_json = False
    if "--json" in args:
        as_json = True
        args.remove("--json")
    if not args:
        print("missing file path", file=sys.stderr)
        return 1
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        if as_json:
            text, layout = extract_layout(args[0])
            out = {"text": (text or "").strip()[:40000], "layout": layout}
            print(json.dumps(out, ensure_ascii=False))
        else:
            text = extract_plain(args[0])
            print((text or "").strip()[:40000])
        return 0
    except Exception as e:
        print("extract error: " + str(e), file=sys.stderr)
        return 1

if __name__ == "__main__":
    sys.exit(main())
