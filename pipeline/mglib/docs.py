"""Knowledge documents: crawl authoritative sites and PDFs, extract text, chunk, and index."""
from __future__ import annotations

import datetime as dt
import hashlib
import html
import io
import json
import re
import urllib.parse
import zipfile
from html.parser import HTMLParser
from pathlib import Path

from .common import RAW, ROOT, http_get, load_json, log, now_iso, save_json, sha256_text
from .sources import artifact_path, documents_registry

DOC_CACHE = RAW / "documents"
TARGET_WORDS = 320
MAX_WORDS = 480


# ---------------------------------------------------------------- fetching with cache

def _cache_paths(url: str) -> tuple[Path, Path]:
    h = hashlib.sha1(url.encode()).hexdigest()[:16]
    return DOC_CACHE / f"{h}.bin", DOC_CACHE / f"{h}.json"


def fetch_cached(url: str, *, max_age_days: int = 25, refresh: bool = False) -> tuple[bytes, dict] | None:
    body_p, meta_p = _cache_paths(url)
    if body_p.exists() and meta_p.exists() and not refresh:
        meta = load_json(meta_p)
        age = dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(meta["retrieved"])
        if age.days < max_age_days:
            return body_p.read_bytes(), meta
    try:
        body, headers = http_get(url, timeout=90)
    except Exception as e:  # noqa: BLE001
        log(f"  skip {url}: {e}")
        if body_p.exists():
            return body_p.read_bytes(), load_json(meta_p)
        return None
    DOC_CACHE.mkdir(parents=True, exist_ok=True)
    body_p.write_bytes(body)
    meta = {"url": url, "final_url": headers.get("final-url", url), "content_type": headers.get("content-type", ""),
            "last_modified": headers.get("last-modified"), "retrieved": now_iso(), "sha256": hashlib.sha256(body).hexdigest()}
    save_json(meta_p, meta)
    return body, meta


# ---------------------------------------------------------------- HTML -> sections

class _Extractor(HTMLParser):
    SKIP = {"script", "style", "nav", "header", "footer", "aside", "form", "noscript", "svg", "button", "select", "template", "iframe"}
    BLOCK = {"p", "li", "td", "th", "dd", "dt", "div", "section", "article", "br", "tr", "blockquote", "summary", "caption"}

    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        # Open elements as (tag, skipping, in_main). Skipping/main state is inherited from the parent, and is
        # restored when the element closes, so a hidden icon or an unclosed tag can't swallow the rest of a page.
        self.stack: list[tuple[str, bool, bool]] = []
        self.has_main = False
        self.title = ""
        self._in_title = False
        self.events: list[tuple[str, str]] = []   # ('h2', text) or ('text', text) ; separate stream for whole page
        self.main_events: list[tuple[str, str]] = []
        self._buf: list[str] = []
        self._heading: str | None = None
        self.links: list[str] = []

    def _flush(self):
        text = re.sub(r"\s+", " ", "".join(self._buf)).strip()
        self._buf = []
        if not text:
            return
        ev = (self._heading or "text", text)
        self.events.append(ev)
        if self.in_main:
            self.main_events.append(ev)

    @property
    def skip_depth(self) -> bool:
        return bool(self.stack) and self.stack[-1][1]

    @property
    def in_main(self) -> bool:
        return bool(self.stack) and self.stack[-1][2]

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "a" and a.get("href"):
            self.links.append(a["href"])
        if tag == "title":
            self._in_title = True
        if tag in self.VOID:
            if tag == "br" and not self.skip_depth:
                self._buf.append(" ")
            return
        skipping = self.skip_depth or tag in self.SKIP or a.get("aria-hidden") == "true" or "visually-hidden" in (a.get("class") or "")
        main = self.in_main or tag == "main" or a.get("role") == "main" or a.get("id") in ("main-content", "main")
        if main and not self.in_main:
            self._flush()
            self.has_main = True
        if not skipping:
            if tag in ("h1", "h2", "h3", "h4"):
                self._flush()
                self._heading = tag
            elif tag in self.BLOCK:
                self._flush()
        self.stack.append((tag, skipping, main))
        if tag == "li" and not skipping:
            self._buf.append("• ")

    def handle_startendtag(self, tag, attrs):
        # Self-closing (<path/>, <br/>): nothing to push.
        a = dict(attrs)
        if tag == "a" and a.get("href"):
            self.links.append(a["href"])

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        if tag in self.VOID:
            return
        # Pop to the matching open element (tolerates unclosed children); ignore stray end tags.
        idx = next((i for i in range(len(self.stack) - 1, -1, -1) if self.stack[i][0] == tag), None)
        if idx is None:
            return
        _, skipping, main = self.stack[idx]
        if not skipping:
            if tag in ("h1", "h2", "h3", "h4"):
                self._flush()
                self._heading = None
            elif tag in self.BLOCK or (main and not (self.stack[idx - 1][2] if idx else False)):
                self._flush()
        del self.stack[idx:]

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        if not self.skip_depth:
            self._buf.append(data)


def html_sections(raw: bytes) -> tuple[str, list[tuple[str, str]], list[str]]:
    p = _Extractor()
    p.feed(raw.decode("utf-8", "replace"))
    p._flush()
    events = p.main_events if p.has_main and p.main_events else p.events
    title = re.sub(r"\s*\|.*$", "", html.unescape(p.title)).strip()
    sections: list[tuple[str, str]] = []
    path: dict[str, str] = {}
    current: list[str] = []
    heading = ""
    for kind, text in events:
        if kind in ("h1", "h2", "h3", "h4"):
            if current:
                sections.append((heading, "\n".join(current)))
                current = []
            level = int(kind[1])
            path = {k: v for k, v in path.items() if int(k[1]) < level}
            path[kind] = text
            heading = " › ".join(v for k, v in sorted(path.items()) if k != "h1") or path.get("h1", "")
            if kind == "h1" and not title:
                title = text
        else:
            current.append(text)
    if current:
        sections.append((heading, "\n".join(current)))
    return title, sections, p.links


def pdf_pages(raw: bytes) -> list[str]:
    from pypdf import PdfReader  # dependency declared in mg.py script metadata
    reader = PdfReader(io.BytesIO(raw))
    pages = []
    for page in reader.pages:
        try:
            t = page.extract_text() or ""
        except Exception:  # noqa: BLE001
            t = ""
        t = re.sub(r"[ \t]+", " ", t)
        t = re.sub(r"\n{3,}", "\n\n", t).strip()
        pages.append(t)
    return pages


# ---------------------------------------------------------------- chunking

BOILERPLATE = re.compile(r"(?i)^(skip to main content|an official website of the united states government|here's how you know|official websites use \.gov|secure \.gov websites use https|back to top|was this page helpful\??|print|share)$")


def _words(s: str) -> int:
    return len(s.split())


def chunk_sections(sections: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Merge small sections and split large ones into ~TARGET_WORDS chunks, keeping headings."""
    out: list[tuple[str, str]] = []
    pending_head, pending = "", []
    for head, text in sections:
        lines = [ln for ln in text.split("\n") if ln.strip() and not BOILERPLATE.match(ln.strip())]
        if not lines:
            continue
        text = "\n".join(lines)
        if _words(text) > MAX_WORDS:
            if pending:
                out.append((pending_head, "\n".join(pending)))
                pending_head, pending = "", []
            buf: list[str] = []
            for ln in lines:
                buf.append(ln)
                if _words("\n".join(buf)) >= TARGET_WORDS:
                    out.append((head, "\n".join(buf)))
                    buf = buf[-1:] if _words(buf[-1]) < 60 else []   # small overlap for context
            if buf and _words("\n".join(buf)) > 25:
                out.append((head, "\n".join(buf)))
            continue
        if pending and _words("\n".join(pending)) + _words(text) > TARGET_WORDS:
            out.append((pending_head, "\n".join(pending)))
            pending_head, pending = "", []
        if not pending:
            pending_head = head
        elif head and head != pending_head:
            text = f"{head}:\n{text}"
        pending.append(text)
    if pending:
        out.append((pending_head, "\n".join(pending)))
    return [(h, t) for h, t in out if _words(t) >= 12]


def chunk_pages(pages: list[str]) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    buf, first = [], 1
    for i, text in enumerate(pages, start=1):
        if not text:
            continue
        if not buf:
            first = i
        buf.append(text)
        joined = "\n".join(buf)
        if _words(joined) >= TARGET_WORDS:
            words = joined.split()
            # split very long pages into word windows
            for s in range(0, len(words), MAX_WORDS):
                piece = " ".join(words[s:s + MAX_WORDS])
                label = f"page {first}" if first == i else f"pages {first}–{i}"
                out.append((label, piece))
            buf = []
    if buf:
        out.append((f"page {first}" if first == len(pages) else f"pages {first}–{len(pages)}", "\n".join(buf)))
    return [(h, t) for h, t in out if _words(t) >= 12]


# ---------------------------------------------------------------- build

class _Writer:
    def __init__(self, con):
        self.con = con
        self.n_docs = 0
        self.n_chunks = 0
        self.texts: dict[str, str] = {}   # source_id -> full text (for fact validation)

    def add(self, source_id: str, title: str, publisher: str, url: str, language: str, kind: str, plan_year, published, retrieved, sha, chunks):
        if not chunks:
            return
        self.con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)",
                         (source_id, title, publisher, url, language, kind, plan_year, published, retrieved, sha))
        self.con.executemany("INSERT INTO chunk (source_id, title, section, body, language, plan_year, url) VALUES (?,?,?,?,?,?,?)",
                             [(source_id, title, h or None, body, language, plan_year, url) for h, body in chunks])
        self.texts[source_id] = "\n".join(b for _, b in chunks)
        self.n_docs += 1
        self.n_chunks += len(chunks)


def _published(meta: dict) -> str | None:
    lm = meta.get("last_modified")
    if not lm:
        return None
    try:
        return dt.datetime.strptime(lm, "%a, %d %b %Y %H:%M:%S %Z").date().isoformat()
    except ValueError:
        return None


def _process(writer: _Writer, url: str, body: bytes, meta: dict, *, source_id: str, publisher: str, language: str,
             title: str | None = None, plan_year=None) -> list[str]:
    ctype = meta.get("content_type", "")
    links: list[str] = []
    if url.lower().endswith(".pdf") or "pdf" in ctype:
        pages = pdf_pages(body)
        chunks = chunk_pages(pages)
        doc_title = title or Path(urllib.parse.urlparse(url).path).stem.replace("-", " ")
        kind = "document"
    elif url.lower().endswith(".txt") or ctype.startswith("text/plain"):
        text = body.decode("utf-8", "replace")
        text = re.sub(r"<[^>]+>", "", text)
        paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
        chunks = chunk_sections([("", "\n".join(paras))])
        doc_title = title or url
        kind = "notice"
    else:
        doc_title, sections, links = html_sections(body)
        chunks = chunk_sections(sections)
        doc_title = title or doc_title or url
        kind = "webpage"
    writer.add(source_id, doc_title, publisher, url, language, kind, plan_year, _published(meta), meta["retrieved"], meta["sha256"], chunks)
    return links


def build(con, *, refresh: bool = False, limit: int | None = None) -> dict[str, str]:
    reg = documents_registry()
    w = _Writer(con)
    for crawl in reg["crawls"]:
        urls: list[str] = []
        if crawl.get("sitemap"):
            got = fetch_cached(crawl["sitemap"], max_age_days=1, refresh=refresh)
            if not got:
                continue
            locs = re.findall(r"<loc>([^<]+)</loc>", got[0].decode("utf-8", "replace"))
            inc = [re.compile(p) for p in crawl.get("include", [])]
            exc = [re.compile(p) for p in crawl.get("exclude", [])]
            for u in locs:
                path = urllib.parse.urlparse(u).path
                if (not inc or any(p.search(path) for p in inc)) and not any(p.search(path) for p in exc):
                    urls.append(u)
            urls = sorted(set(urls))
        else:
            urls = list(crawl["start"])
        if limit:
            urls = urls[:limit]
        seen: set[str] = set()
        queue = list(urls)
        max_pages = crawl.get("max_pages", 10_000)
        log(f"docs {crawl['id']}: {len(queue)} starting URLs")
        while queue and len(seen) < max_pages:
            u = queue.pop(0).split("#")[0]
            if u in seen:
                continue
            seen.add(u)
            got = fetch_cached(u, refresh=refresh)
            if not got:
                continue
            body, meta = got
            path = urllib.parse.urlparse(u).path
            links = _process(w, u, body, meta, source_id=f"{crawl['id']}:{path}", publisher=crawl["publisher"], language=crawl["language"])
            if crawl.get("follow_hosts"):
                inc = [re.compile(p) for p in crawl.get("include", [])]
                exc = [re.compile(p) for p in crawl.get("exclude", [])]
                for href in links:
                    full = urllib.parse.urljoin(u, href).split("#")[0]
                    pu = urllib.parse.urlparse(full)
                    if pu.netloc in crawl["follow_hosts"] and full not in seen and \
                            (not inc or any(p.search(pu.path) for p in inc)) and not any(p.search(pu.path) for p in exc):
                        queue.append(full)
            if len(seen) % 50 == 0:
                log(f"  {crawl['id']}: {len(seen)} pages")
    for f in reg["files"]:
        if f.get("from_dataset") == "cms-landscape":
            p = artifact_path("cms-landscape", f.get("plan_year"))
            if p:
                with zipfile.ZipFile(p) as z:
                    name = next(n for n in z.namelist() if "readme" in n.lower())
                    text = z.read(name).decode("cp1252", "replace")
                w.add(f["id"], f["title"], f["publisher"], "https://www.cms.gov/medicare/coverage/prescription-drug-coverage", "en", "document",
                      f.get("plan_year"), None, now_iso(), sha256_text(text), chunk_sections([("", text)]))
            continue
        got = fetch_cached(f["url"], refresh=refresh)
        if got:
            _process(w, f["url"], got[0], got[1], source_id=f["id"], publisher=f["publisher"], language=f["language"], title=f["title"], plan_year=f.get("plan_year"))
    for m in reg.get("manual", []):
        p = ROOT / m["file"]
        if not p.exists():
            log(f"  manual source missing (optional): {m['file']} — {m.get('note', '')}")
            continue
        body = p.read_bytes()
        meta = {"retrieved": dt.datetime.fromtimestamp(p.stat().st_mtime, dt.timezone.utc).replace(microsecond=0).isoformat(),
                "sha256": hashlib.sha256(body).hexdigest(), "content_type": "application/pdf" if p.suffix == ".pdf" else "text/html"}
        _process(w, m["url"], body, meta, source_id=m["id"], publisher=m["publisher"], language=m["language"], title=m["title"])
    con.execute("INSERT INTO chunk_fts(chunk_fts) VALUES('rebuild')")
    log(f"docs: {w.n_docs} documents, {w.n_chunks} chunks")
    return w.texts
