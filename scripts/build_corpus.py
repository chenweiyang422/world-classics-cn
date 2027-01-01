#!/usr/bin/env python3
"""
Builds structured corpus JSON (books, chapters, paragraphs, footnotes, glossaries, review items)
from all 14 translation PDFs, their matching original-language EPUBs, both glossary Markdown files,
and the real editorial review report (译著审校报告_副本.md).
"""
import json
import os
import re
import html as html_lib
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

BASE_TRANS = Path("/Users/yang/my projects/translation")
BASE_ORIG = Path("/Users/yang/my projects/books/原著书库/01哲学")
DATA_DIR = BASE_TRANS / "platform" / "data"

BOOKS_META = [
    {
        "slug": "euthyphro-apology-crito",
        "pdf": "游叙弗伦·苏格拉底的申辩·克力同.pdf",
        "epub": str(BASE_ORIG / "02. 游叙弗伦·苏格拉底的申辩·克力同 — Εὐθύφρων · Ἀπολογία Σωκράτους · Κρίτων.epub"),
        "title": "游叙弗伦·苏格拉底的申辩·克力同",
        "original_title": "Εὐθύφρων · Ἀπολογία Σωκράτους · Κρίτων",
        "author": "柏拉图",
        "author_original": "Πλάτων (Plato)",
        "author_dates": "前 427 — 前 347",
        "era": "古希腊",
        "category": "哲学",
        "language": "古希腊语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（作者逝世逾 2300 年；底本为 1905 年牛津古典文本及 Perseus CC BY-SA 4.0 数字化文本）",
        "source_edition": "Oxford Classical Texts, John Burnet 校勘本《柏拉图全集》第一卷（Clarendon Press, 1905）",
        "source_url": "https://github.com/PerseusDL/canonical-greekLit",
        "glossary_key": "plato",
        "cover_color": "#284664",
        "anchor_mode": "stephanus",
        "summary": "柏拉图记述苏格拉底受审与就义前后言行的三篇经典早期对话，探讨虔敬的本质、哲人的使命与公民对城邦法律的义务。"
    },
    {
        "slug": "republic",
        "pdf": "理想国.pdf",
        "epub": str(BASE_ORIG / "01. 理想国 — Πολιτεία.epub"),
        "title": "理想国",
        "original_title": "Πολιτεία",
        "author": "柏拉图",
        "author_original": "Πλάτων (Plato)",
        "author_dates": "前 427 — 前 347",
        "era": "古希腊",
        "category": "政治哲学",
        "language": "古希腊语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（作者逝世逾 2300 年；底本为 1905 年牛津古典文本及 Perseus CC BY-SA 4.0）",
        "source_edition": "Oxford Classical Texts, John Burnet 校勘本《柏拉图全集》第四卷（Clarendon Press, 1905）",
        "source_url": "https://github.com/PerseusDL/canonical-greekLit",
        "glossary_key": "plato",
        "cover_color": "#1E3A5F",
        "anchor_mode": "stephanus",
        "summary": "西方政治哲学与形而上学的奠基巨著，全书十卷由“何谓正义”出发，展开理想城邦、理念论、洞穴之喻与政制流变。"
    },
    {
        "slug": "poetics",
        "pdf": "诗学.pdf",
        "epub": str(BASE_ORIG / "04. 诗学 — Περὶ ποιητικῆς.epub"),
        "title": "诗学",
        "original_title": "Περὶ ποιητικῆς",
        "author": "亚里士多德",
        "author_original": "Ἀριστοτέλης (Aristotle)",
        "author_dates": "前 384 — 前 322",
        "era": "古希腊",
        "category": "美学与文艺理论",
        "language": "古希腊语",
        "status": "已定稿",
        "copyright_status": "公有领域已核验（古典原著属公有领域；Perseus 数字化文本遵循 CC BY-SA 4.0）",
        "source_edition": "Oxford Classical Texts, Rudolf Kassel 校勘本（Clarendon Press, 1965）",
        "source_url": "https://github.com/PerseusDL/canonical-greekLit",
        "glossary_key": "aristotle",
        "cover_color": "#7C2D26",
        "anchor_mode": "bekker",
        "summary": "奠定西方文艺理论与美学传统的经典，系统剖析摹仿、悲剧六要素、情节突转与发现、以及“净化”（katharsis）机制。"
    },
    {
        "slug": "metaphysics",
        "pdf": "形而上学.pdf",
        "epub": str(BASE_ORIG / "03. 形而上学 — τὰ Μετὰ τὰ Φυσικά.epub"),
        "title": "形而上学",
        "original_title": "τὰ Μετὰ τὰ Φυσικά",
        "author": "亚里士多德",
        "author_original": "Ἀριστοτέλης (Aristotle)",
        "author_dates": "前 384 — 前 322",
        "era": "古希腊",
        "category": "哲学",
        "language": "古希腊语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（古典原著属公有领域；W. D. Ross 1924 校勘本及 Perseus 文本）",
        "source_edition": "Oxford Classical Texts, W. D. Ross 校勘本（Clarendon Press, 1924）",
        "source_url": "https://github.com/PerseusDL/canonical-greekLit",
        "glossary_key": "aristotle",
        "cover_color": "#5B342E",
        "anchor_mode": "bekker",
        "summary": "探索“作为存在的存在”的十四卷第一哲学巨著，涵盖四因说、矛盾律、实体论、潜能与现实及不动的第一推动者。"
    },
    {
        "slug": "memorabilia",
        "pdf": "回忆苏格拉底.pdf",
        "epub": str(BASE_ORIG / "05. 回忆苏格拉底 — Ἀπομνημονεύματα.epub"),
        "title": "回忆苏格拉底",
        "original_title": "Ἀπομνημονεύματα",
        "author": "色诺芬",
        "author_original": "Ξενοφῶν (Xenophon)",
        "author_dates": "约前 430 — 前 354",
        "era": "古希腊",
        "category": "哲学",
        "language": "古希腊语",
        "status": "筹备中",
        "copyright_status": "公有领域已核验（古典原著属公有领域；1921 年牛津古典文本马钱特校勘本）",
        "source_edition": "Oxford Classical Texts, E. C. Marchant 校勘本《色诺芬全集》第二卷（1921）",
        "source_url": "https://github.com/PerseusDL/canonical-greekLit",
        "glossary_key": "xenophon",
        "cover_color": "#3B5949",
        "anchor_mode": "proportional",
        "summary": "苏格拉底弟子色诺芬撰写的四卷回忆录，与柏拉图对话录形成互补，生动展现苏格拉底论自制、友谊、家政与城邦治理的教诲。"
    },
    {
        "slug": "meditations-descartes",
        "pdf": "第一哲学沉思集.pdf",
        "epub": str(BASE_ORIG / "09. 第一哲学沉思集.epub"),
        "title": "第一哲学沉思集",
        "original_title": "Meditationes de prima philosophia",
        "author": "笛卡尔",
        "author_original": "René Descartes",
        "author_dates": "1596 — 1650",
        "era": "近代早期（17世纪）",
        "category": "哲学",
        "language": "拉丁语",
        "status": "已定稿",
        "copyright_status": "公有领域已核验（1641 年首版，作者逝世逾 370 年；拉丁语维基文库 Adam-Tannery 本）",
        "source_edition": "Adam & Tannery 标准校勘本《笛卡尔全集》第七卷（1641 拉丁语首版）",
        "source_url": "https://la.wikisource.org/wiki/Meditationes_de_prima_philosophia_%28Adam_et_Tannery%29",
        "glossary_key": "descartes",
        "cover_color": "#364958",
        "anchor_mode": "proportional",
        "summary": "近代哲学奠基之作，通过普遍怀疑、我思故我在、上帝存在证明与心物二元论六篇沉思，重建人类知识的确定性根基。"
    },
    {
        "slug": "treatise-emendation-intellect",
        "pdf": "知性改进论.pdf",
        "epub": str(BASE_ORIG / "14. 知性改进论.epub"),
        "title": "知性改进论",
        "original_title": "Tractatus de intellectus emendatione",
        "author": "斯宾诺莎",
        "author_original": "Benedictus de Spinoza",
        "author_dates": "1632 — 1677",
        "era": "近代早期（17世纪）",
        "category": "哲学",
        "language": "拉丁语",
        "status": "已定稿",
        "copyright_status": "公有领域已核验（1677 年《遗著集》首版，作者逝世逾 340 年；拉丁语维基文库底本）",
        "source_edition": "《遗著集》（Opera Posthuma, 1677）拉丁语底本",
        "source_url": "https://la.wikisource.org/wiki/Tractatus_de_intellectus_emendatione%2C_et_de_via_qua_optime_in_veram_rerum_cognitionem_dirigitur",
        "glossary_key": "spinoza",
        "cover_color": "#2E5266",
        "anchor_mode": "proportional",
        "summary": "斯宾诺莎早期方法论与认识论名篇，以探寻永恒真善开篇，区分四种认知方式并阐述澄清观念、引导知性臻于真知之途径。"
    },
    {
        "slug": "ethics-spinoza",
        "pdf": "伦理学.pdf",
        "epub": str(BASE_ORIG / "13. 伦理学.epub"),
        "title": "伦理学",
        "original_title": "Ethica, ordine geometrico demonstrata",
        "author": "斯宾诺莎",
        "author_original": "Benedictus de Spinoza",
        "author_dates": "1632 — 1677",
        "era": "近代早期（17世纪）",
        "category": "哲学",
        "language": "拉丁语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（1677 年《遗著集》首版；拉丁语维基文库底本）",
        "source_edition": "《遗著集》（Opera Posthuma, 1677）《按几何学方式证明的伦理学》",
        "source_url": "https://la.wikisource.org/wiki/Ethica",
        "glossary_key": "spinoza",
        "cover_color": "#264653",
        "anchor_mode": "proportional",
        "summary": "以几何学公理演绎体例写就的一元论哲学体系，依次论证神即自然、心灵起源、情感力学、人的奴役以及通往理智自由的道路。"
    },
    {
        "slug": "man-a-machine",
        "pdf": "人是机器.pdf",
        "epub": str(BASE_ORIG / "31. 人是机器.epub"),
        "title": "人是机器",
        "original_title": "L’Homme machine",
        "author": "拉美特利",
        "author_original": "Julien Offray de La Mettrie",
        "author_dates": "1709 — 1751",
        "era": "启蒙时代（18世纪）",
        "category": "哲学",
        "language": "法语",
        "status": "筹备中",
        "copyright_status": "公有领域已核验（1748 年莱顿初版，作者逝世逾 270 年；法语维基文库底本）",
        "source_edition": "1748 年莱顿埃利·吕扎克初版（Élie Luzac fils, Leyde, 1748）",
        "source_url": "https://fr.wikisource.org/wiki/L%E2%80%99Homme_machine_%281748%29",
        "glossary_key": "lamettrie",
        "cover_color": "#6B4E3D",
        "anchor_mode": "proportional",
        "summary": "十八世纪法国启蒙医学唯物主义的犀利宣言，以解剖学与生理实验反驳身心二元论，将灵魂活动归于生命机体的精妙组织构造。"
    },
    {
        "slug": "enquiry-human-understanding",
        "pdf": "人类理解研究.pdf",
        "epub": str(BASE_ORIG / "11. 人类理解研究.epub"),
        "title": "人类理解研究",
        "original_title": "An Enquiry Concerning Human Understanding",
        "author": "大卫·休谟",
        "author_original": "David Hume",
        "author_dates": "1711 — 1776",
        "era": "启蒙时代（18世纪）",
        "category": "哲学",
        "language": "英语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（1777 年定本，作者逝世逾 240 年；古登堡计划 #9662）",
        "source_edition": "1777 年定本（L. A. Selby-Bigge 编校牛津标准本，原 1748 年首版）",
        "source_url": "https://www.gutenberg.org/ebooks/9662",
        "glossary_key": "hume",
        "cover_color": "#4A5759",
        "anchor_mode": "proportional",
        "summary": "英国经验主义与怀疑论的明晰杰作，提出印象与观念之分、“休谟之叉”、对因果必然联系的剖析以及关于奇迹与温和怀疑论的经典论证。"
    },
    {
        "slug": "critique-practical-reason",
        "pdf": "实践理性批判.pdf",
        "epub": str(BASE_ORIG / "16. 实践理性批判.epub"),
        "title": "实践理性批判",
        "original_title": "Kritik der praktischen Vernunft",
        "author": "伊曼努尔·康德",
        "author_original": "Immanuel Kant",
        "author_dates": "1724 — 1804",
        "era": "启蒙时代（18世纪）",
        "category": "哲学",
        "language": "德语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（1788 年首版，作者逝世逾 220 年；古登堡计划 #49543）",
        "source_edition": "普鲁士皇家科学院版《康德全集》第五卷（原 1788 年首版，内嵌 Ak. 页码）",
        "source_url": "https://www.gutenberg.org/ebooks/49543",
        "glossary_key": "kant",
        "cover_color": "#3D314A",
        "anchor_mode": "proportional",
        "summary": "康德“三大批判”之第二部，确立道德律作为“理性事实”、定言命令、意志自律、对道德律的敬重以及至善与三大实践公设。"
    },
    {
        "slug": "birth-of-tragedy",
        "pdf": "悲剧的诞生.pdf",
        "epub": str(BASE_ORIG / "22. 悲剧的诞生.epub"),
        "title": "悲剧的诞生",
        "original_title": "Die Geburt der Tragödie aus dem Geiste der Musik",
        "author": "弗里德里希·尼采",
        "author_original": "Friedrich Nietzsche",
        "author_dates": "1844 — 1900",
        "era": "19世纪",
        "category": "美学与文艺理论",
        "language": "德语",
        "status": "筹备中",
        "copyright_status": "公有领域已核验（1872/1886 年版，作者逝世逾 120 年；古登堡计划 #7206）",
        "source_edition": "1886 年增订定本《悲剧的诞生，或希腊精神与悲观主义》（原 1872 年首版）",
        "source_url": "https://www.gutenberg.org/ebooks/7206",
        "glossary_key": "nietzsche",
        "cover_color": "#6D2E46",
        "anchor_mode": "proportional",
        "summary": "尼采震撼学界的成名之作，以日神精神与酒神精神的对立统一剖析古希腊悲剧的兴起、苏格拉底主义导致的悲剧衰亡及现代文化危机。"
    },
    {
        "slug": "origin-german-tragic-drama",
        "pdf": "德国悲悼剧的起源.pdf",
        "epub": str(BASE_TRANS / "Ursprung des deutschen Trauerspiels .epub"),
        "title": "德国悲悼剧的起源",
        "original_title": "Ursprung des deutschen Trauerspiels",
        "author": "瓦尔特·本雅明",
        "author_original": "Walter Benjamin",
        "author_dates": "1892 — 1940",
        "era": "20世纪",
        "category": "美学与文艺理论",
        "language": "德语",
        "status": "校对中",
        "copyright_status": "公有领域已核验（作者于 1940 年逝世，已超过欧洲及中国 70/50 年版权保护期）",
        "source_edition": "苏尔坎普版《瓦尔特·本雅明全集》第一卷第一册（原著 1925 年，1928 年首版）",
        "source_url": "translation/Ursprung des deutschen Trauerspiels .epub",
        "glossary_key": "benjamin",
        "cover_color": "#4A3B32",
        "anchor_mode": "proportional",
        "summary": "二十世纪文化批判与美学思想奇书，以深邃的《认识批判序言》发端，重估德国巴洛克悲悼剧、主权者忧郁与寓言（Allegorie）的救赎意涵。"
    },
    {
        "slug": "road-to-serfdom",
        "pdf": "通往奴役之路.pdf",
        "epub": str(BASE_TRANS / "The Road to Serfdom.epub"),
        "title": "通往奴役之路",
        "original_title": "The Road to Serfdom",
        "author": "弗里德里希·哈耶克",
        "author_original": "Friedrich A. von Hayek",
        "author_dates": "1899 — 1992",
        "era": "20世纪",
        "category": "政治哲学",
        "language": "英语",
        "status": "校对中",
        "copyright_status": "合规待复核（原著 1944 年首版，作者 1992 年逝世；MVP 阶段依据 translation 文件夹内部审校范围纳入学习与研究性比对）",
        "source_edition": "芝加哥大学出版社《哈耶克文集》第二卷定本（Bruce Caldwell 编，原 1944 年首版）",
        "source_url": "translation/The Road to Serfdom.epub",
        "glossary_key": "hayek",
        "cover_color": "#2B4C3F",
        "anchor_mode": "proportional",
        "summary": "二十世纪自由主义政治经济学里程碑，深刻警示中央计划经济如何侵蚀法治、个人自由与多元价值，进而滑向极权统治的制度逻辑。"
    }
]


def clean_html_text(s: str) -> str:
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"<small[^>]*>(.*?)</small>", r"[\1] ", s, flags=re.S | re.I)
    s = re.sub(r"<sup[^>]*>.*?</sup>", "", s, flags=re.S | re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = html_lib.unescape(s)
    s = re.sub(r"[ \t\u00a0]+", " ", s)
    s = re.sub(r"\n+", " ", s)
    return s.strip()


def extract_epub_paragraphs(epub_path: str):
    """Extract clean body paragraphs from an EPUB in spine order."""
    with zipfile.ZipFile(epub_path) as z:
        opf = next((n for n in z.namelist() if n.endswith(".opf")), None)
        spine = []
        if opf:
            root = ET.fromstring(z.read(opf))
            manifest = {}
            for item in root.findall(".//{http://www.idpf.org/2007/opf}item"):
                manifest[item.attrib.get("id")] = item.attrib.get("href")
            base = os.path.dirname(opf)
            for ref in root.findall(".//{http://www.idpf.org/2007/opf}itemref"):
                href = manifest.get(ref.attrib.get("idref"))
                if href:
                    full = os.path.normpath(os.path.join(base, href)) if base else href
                    if full in z.namelist():
                        spine.append(full)
        if not spine:
            spine = [n for n in sorted(z.namelist()) if n.endswith((".xhtml", ".html", ".htm"))]

        sections = []
        skip_patterns = [
            "Project Gutenberg", "gutenberg.org", "Perseus Digital Library",
            "Wikisource", "Distributed Proofreaders", "eBook #", "Release date",
            "Title page", "Navigation", "Copyright", "Table of Contents",
            "Transcriber's Note", "END OF THE PROJECT GUTENBERG", "START OF THE PROJECT GUTENBERG",
            "SLUB TEI", "Oxford, UK", "Clarendon Press",
            "Title:", "Author:", "Herausgeber: Paul Natorp",
        ]

        for sf in spine:
            low = sf.lower()
            if any(k in low for k in ["nav.", "toc.", "cover", "titlepage", "about.", "colophon", "copyright"]):
                continue
            raw = z.read(sf).decode("utf-8", errors="ignore")
            body_m = re.search(r"<body[^>]*>(.*)</body>", raw, re.S | re.I)
            body = body_m.group(1) if body_m else raw
            # Remove footnotes/endnotes divs and Chicago-press endnote/heading paragraphs
            body = re.sub(r"<div[^>]*class=[\"'][^\"']*footnote[^\"']*[\"'][^>]*>.*?</div>", "", body, flags=re.S | re.I)

            h_m = re.search(r"<h[1-3][^>]*>(.*?)</h[1-3]>", body, re.S | re.I)
            sec_title = clean_html_text(h_m.group(1)) if h_m else os.path.basename(sf)

            raw_ps = re.findall(r"<p([^>]*)>(.*?)</p>", body, re.S | re.I)
            paras = []
            pending_speaker = ""
            for p_attrs, rp in raw_ps:
                cls_m = re.search(r'class=["\']([^"\']+)["\']', p_attrs, re.I)
                p_cls = (cls_m.group(1).strip().lower() if cls_m else "")
                # Skip endnotes and chapter number/title headings in Chicago Press / Hayek EPUB
                if p_cls in ("ntx", "ct", "ct1"):
                    continue
                txt = clean_html_text(rp)
                if not txt or len(txt) < 2:
                    continue
                if any(sp in txt for sp in skip_patterns):
                    continue
                # Merge epigraph / block-quote attributions (e.g. "—F. D. Roosevelt", "—Lord Acton") into preceding quote
                if (p_cls in ("extr", "txr") or (re.match(r"^[—–-]{1,2}\s*\S", txt) and len(txt) <= 80)) and paras:
                    paras[-1] = paras[-1].rstrip() + " " + txt
                    continue
                # Merge short Greek speaker labels like "[2a] ΕΥΘ." or "ΣΩ." into the next paragraph
                if re.match(r"^(\[\w+\]\s*)*[Α-ΩA-Z]{2,8}\.$", txt) or (len(txt) <= 18 and txt.endswith(".") and " " not in txt.replace("[", "").replace("]", "").strip()[-8:]):
                    pending_speaker = (pending_speaker + " " + txt).strip()
                    continue
                if pending_speaker:
                    txt = pending_speaker + " " + txt
                    pending_speaker = ""
                paras.append(txt)
            if pending_speaker and paras:
                paras[-1] += " " + pending_speaker

            if paras:
                sections.append({"file": sf, "title": sec_title, "paragraphs": paras})
        return sections


def parse_pdf_page(text: str, book_title: str, chapter_title: str):
    """Split a PDF page into body lines and footnote entries cleanly without header leaks."""
    lines = [l.rstrip() for l in text.split("\n")]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    if not lines:
        return [], {}

    # Drop trailing page number (digits or roman numerals i, ii, iii, iv)
    if re.match(r"^(\d+|[ivxlcdm]+)$", lines[-1].strip(), re.I):
        lines.pop()

    # Drop running header on line 0 (whitespace-insensitive comparison)
    if lines and len(lines) > 2:
        first = lines[0].strip()
        first_ns = re.sub(r"\s+", "", first)
        clean_bt = re.sub(r"\s+", "", book_title.replace("《", "").replace("》", ""))
        ch_ns = re.sub(r"\s+", "", chapter_title)
        if (
            first_ns == f"《{clean_bt}》"
            or first_ns == clean_bt
            or first_ns == ch_ns
            or (
                len(first_ns) >= 3
                and len(first_ns) <= 44
                and (first_ns in ch_ns or ch_ns.startswith(first_ns) or first_ns.startswith(ch_ns))
            )
        ):
            lines.pop(0)

    body_lines = []
    footnotes = {}
    in_fn = False
    cur_fn_num = None
    cur_fn_buf = []

    # Match all footnote tag variants: 【译注】, 【原注】, 【编者注】, 【原注／编者注】, 【 译 注 】, etc.
    fn_tagged_re = re.compile(r"^\[(\d+)\]\s*(【[^】]{1,14}】.*)$")
    fn_any_re = re.compile(r"^\[(\d+)\]\s+(.+)$")

    for ln in lines:
        st = ln.strip()
        if not st:
            continue
        m_tag = fn_tagged_re.match(st)
        m_any = fn_any_re.match(st) if in_fn else None
        if m_tag:
            if cur_fn_num is not None:
                footnotes[cur_fn_num] = "".join(cur_fn_buf).strip()
            in_fn = True
            cur_fn_num = m_tag.group(1)
            # Normalize spaced tags like 【 译 注 】 -> 【译注】
            norm_fn = re.sub(r"【\s*([^】]+?)\s*】", lambda mm: "【" + re.sub(r"\s+", "", mm.group(1)) + "】", m_tag.group(2).strip(), count=1)
            cur_fn_buf = [norm_fn]
        elif m_any:
            if cur_fn_num is not None:
                footnotes[cur_fn_num] = "".join(cur_fn_buf).strip()
            cur_fn_num = m_any.group(1)
            cur_fn_buf = [m_any.group(2).strip()]
        elif in_fn:
            cur_fn_buf.append(st)
        else:
            # Attach stray single-punctuation lines (e.g. "。" after "[2]\n。") to previous body line
            if body_lines and len(st) <= 2 and all(ch in "。？！…」』”：；，、.,!?;:）)" for ch in st):
                body_lines[-1] = body_lines[-1].rstrip() + st
            else:
                body_lines.append(ln)

    if cur_fn_num is not None:
        footnotes[cur_fn_num] = "".join(cur_fn_buf).strip()

    return body_lines, footnotes


def smart_join_cn(prev: str, nxt: str) -> str:
    if not prev:
        return nxt
    # Add space if joining Latin/Greek words across line wrap
    if re.search(r"[A-Za-z0-9\u0370-\u03ff\u1f00-\u1fff]$", prev) and re.match(r"^[A-Za-z0-9\u0370-\u03ff\u1f00-\u1fff]", nxt):
        return prev + " " + nxt
    return prev + nxt


def lines_to_paragraphs(all_lines):
    """Reconstruct natural Chinese paragraphs from PDF extracted lines."""
    paras = []
    buf = ""

    def flush():
        nonlocal buf
        t = buf.strip()
        if t:
            paras.append(t)
        buf = ""

    end_punct = set("。？！…」』”：；")
    speaker_re = re.compile(r"^(【\d+[a-e]】\s*)?[\u4e00-\u9fa5·]{2,8}：")
    section_re = re.compile(r"^(【\d+[a-e]】|第[一二三四五六七八九十百千\d]+[卷章节部分篇]|定义\s*[一二三四五六七八九十\d]|公理\s*[一二三四五六七八九十\d]|命题\s*[一二三四五六七八九十\d]|证明[：:]|推论[：:]|附释[：:]|引理\s*\d+|公设\s*\d+|\d+\.\s+)")

    for raw_ln in all_lines:
        st = raw_ln.strip()
        if not st:
            continue
        # Skip standalone Greek/Latin/English subtitle right under chapter heading if very short
        if not buf:
            buf = st
            continue

        prev_ends_sentence = buf[-1] in end_punct or re.search(r"\[\d+\]$", buf) is not None
        starts_speaker = speaker_re.match(st) is not None
        starts_section = section_re.match(st) is not None
        prev_is_short_line = len(buf.split("\n")[-1]) < 30

        # Start a new paragraph if:
        # 1) Speaker dialogue turn or structural heading (定义/命题/Stephanus anchor)
        # 2) Previous line ended a sentence AND was visibly shorter than a full PDF line (~35-44 chars), OR buffer is already long (>240 chars) and ended a sentence
        if starts_speaker or starts_section:
            flush()
            buf = st
        elif prev_ends_sentence and (len(st) >= 4) and (
            (len(buf) > 220) or (prev_is_short_line and len(buf) > 15)
        ):
            flush()
            buf = st
        else:
            # Check if previous line itself (not whole buf) was short and ended sentence
            buf = smart_join_cn(buf, st)

    flush()
    # Second pass: track line lengths properly via a cleaner helper
    return paras


def visual_em_width(s: str) -> float:
    """Estimate visual line width in CJK ems (CJK ~1.0, ASCII/Greek/Latin ~0.52)."""
    w = 0.0
    for ch in s:
        o = ord(ch)
        if 0x3000 <= o <= 0x9FFF or 0xFF00 <= o <= 0xFFEF:
            w += 1.0
        else:
            w += 0.52
    return w


def pages_to_paragraphs(page_blocks, book_title, chapter_title):
    """Reconstruct natural Chinese paragraphs from PDF pages without mid-sentence cuts, header leaks, or footnote spillovers."""
    paras = []
    all_footnotes = {}

    cur = ""
    prev_line_len = 0
    end_punct = set("。？！…」』”")
    fn_closed_punct = set("。？！…」』”〕】.)")
    speaker_re = re.compile(r"^(【\d+[a-e]】\s*)?[\u4e00-\u9fa5·]{2,8}：")
    struct_re = re.compile(
        r"^(定义\s*[一二三四五六七八九十\dIVX]+|公理\s*[一二三四五六七八九十\dIVX]+|命题\s*[一二三四五六七八九十\dIVX]+|证明[：:]|推论[一二三四五六七八九十\d]*[：:]|附释[一二三四五六七八九十\d]*[：:]|引理\s*\d+|公设\s*\d+|§\s*\d+|第[一二三四五六七八九十百\d]+[章节卷篇部])"
    )
    anchor_in_line_re = re.compile(r"【(?:\d+[a-e]|Ak\.\d+|§\s*\d+)】")

    # First pass: parse each page and re-attach cross-page spillover footnotes (smaller-font lines at bottom of page N+1)
    parsed_pages = []
    for pg_num, pg_text in page_blocks:
        blines, fns = parse_pdf_page(pg_text, book_title, chapter_title)
        parsed_pages.append([pg_num, blines, fns])

    # Estimate typical body visual width (in CJK ems) across top lines of pages
    top_widths = []
    for _, blines, _ in parsed_pages:
        for l in blines[:12]:
            st = l.strip()
            if len(st) >= 20:
                top_widths.append(visual_em_width(st))
    body_med_em = sorted(top_widths)[int(len(top_widths) * 0.6)] if top_widths else 36.5

    prev_open_fn = None  # (page_idx, fn_key)
    for idx_pg, (pg_num, blines, fns) in enumerate(parsed_pages):
        if prev_open_fn is not None and blines:
            p_idx_prev, prev_key = prev_open_fn
            # Scan backwards from bottom of blines for smaller-font spillover footnote lines
            k = len(blines)
            while k > 0:
                st = blines[k - 1].strip()
                if anchor_in_line_re.search(st):
                    break
                w = visual_em_width(st)
                is_spill_marker = (
                    st.startswith("者注：")
                    or st.startswith("〕〔")
                    or st.startswith("〔编者注")
                    or st.startswith("〔译注：")
                    or (k == len(blines) and st.endswith("〕") and not st.startswith("〔"))
                )
                if w >= body_med_em + 4.5 or is_spill_marker:
                    k -= 1
                elif k < len(blines) and (w >= body_med_em + 2.5 or (len(st) <= 20 and st.endswith(("。", "〕", "”", "）")))):
                    # Closing short tail line already included when walking up; handle wrapped short line inside spillover
                    break
                else:
                    # Allow a single short closing line at the very bottom if lines immediately above it are clearly wider footnote lines
                    if k == len(blines) and k >= 2 and visual_em_width(blines[k - 2].strip()) >= body_med_em + 4.5 and not anchor_in_line_re.search(blines[k - 2]):
                        k -= 1
                    else:
                        break
            if k < len(blines):
                spill_lines = [x.strip() for x in blines[k:]]
                spill_text = "".join(spill_lines)
                parsed_pages[p_idx_prev][2][prev_key] = smart_join_cn(parsed_pages[p_idx_prev][2][prev_key], spill_text)
                parsed_pages[idx_pg][1] = blines[:k]
                blines = parsed_pages[idx_pg][1]

        # Check if this page ends with an incomplete footnote
        if fns:
            last_key = list(fns.keys())[-1]
            last_val = fns[last_key].strip()
            unclosed_bracket = last_val.count("〔") > last_val.count("〕")
            if last_val and (last_val[-1] not in fn_closed_punct or unclosed_bracket):
                prev_open_fn = (idx_pg, last_key)
            else:
                prev_open_fn = None
        else:
            prev_open_fn = None

    lengths = []
    for _, blines, _ in parsed_pages:
        for l in blines:
            if len(l.strip()) >= 20:
                lengths.append(len(l.strip()))
    full_line_len = sorted(lengths)[int(len(lengths) * 0.72)] if lengths else 38
    short_thresh = max(18, int(full_line_len * 0.84))

    def flush():
        nonlocal cur
        t = cur.strip()
        if t:
            paras.append(t)
        cur = ""

    for idx_pg, (pg_num, blines, fns) in enumerate(parsed_pages):
        for k, v in fns.items():
            all_footnotes[f"{pg_num}:{k}"] = (k, v)
            if k not in all_footnotes:
                all_footnotes[k] = v

        for idx_ln, ln in enumerate(blines):
            st = ln.strip()
            if not st:
                continue
            # Skip chapter title / subtitle lines repeated on first page of chapter
            st_nospace = re.sub(r"\s+", "", st)
            ch_nospace = re.sub(r"\s+", "", chapter_title)
            if idx_pg == 0 and idx_ln <= 2 and (
                st_nospace == ch_nospace
                or (len(st_nospace) < 35 and st_nospace in ch_nospace)
                or (len(st) < 40 and not re.search(r"[\u4e00-\u9fa5]", st))
            ):
                continue

            if not cur:
                cur = st
                prev_line_len = len(st)
                continue

            # Merge epigraph attribution line (e.g. "——阿克顿勋爵[2]") directly onto the epigraph quote so EN & CN align 1-to-1!
            is_epigraph_attr = st.startswith("——") and len(st) <= 42 and not re.search(r"[，。；！？]", st[:-4] if len(st) > 4 else st)
            if is_epigraph_attr and len(cur) <= 220:
                cur = cur.rstrip() + " " + st
                flush()
                prev_line_len = 0
                continue

            prev_ends_sent = (cur[-1] in end_punct) or bool(re.search(r"[。？！…」』”](\[\d+\])+$", cur))
            # Only allow speaker/structure breaks when the previous line actually finished a sentence or heading!
            is_speaker = prev_ends_sent and bool(speaker_re.match(st))
            is_struct = (prev_ends_sent or prev_line_len <= short_thresh) and bool(struct_re.match(st))
            is_short_break = prev_line_len <= short_thresh and (prev_ends_sent or cur.endswith("："))

            if is_speaker or is_struct or is_short_break:
                flush()
                cur = st
            else:
                cur = smart_join_cn(cur, st)
            prev_line_len = len(st)

    flush()

    # Post-merge tiny stray fragments (<12 chars) unless dialogue or structural heading
    merged = []
    for p in paras:
        if merged and len(p) < 12 and "：" not in p and not struct_re.match(p):
            merged[-1] = smart_join_cn(merged[-1], p)
        else:
            merged.append(p)

    # Split overly huge paragraphs (>820 chars) strictly at clean sentence boundaries (NEVER mid-sentence!)
    final_paras = []
    sent_find_re = re.compile(r".+?(?:[。？！](?:[」』”’]|\[\d+\])*|$)")
    for p in merged:
        if len(p) <= 820:
            final_paras.append(p)
        else:
            sents = [s for s in sent_find_re.findall(p) if s]
            if len(sents) <= 1:
                final_paras.append(p)
                continue
            acc = ""
            for s in sents:
                if acc and len(acc) + len(s) > 520:
                    final_paras.append(acc.strip())
                    acc = s
                else:
                    acc += s
            if acc.strip():
                final_paras.append(acc.strip())

    # Attach footnotes referenced as [n] in each paragraph
    attached = []
    for i, p in enumerate(final_paras):
        refs = re.findall(r"\[(\d+)\]", p)
        p_fns = []
        seen = set()
        for r in refs:
            if r not in seen and r in all_footnotes and isinstance(all_footnotes[r], str):
                seen.add(r)
                p_fns.append({"num": int(r), "text": all_footnotes[r]})
        attached.append({"text": p, "footnotes": p_fns})

    return attached


def extract_anchor(text: str):
    m = re.search(r"[【\[](\d{1,4}[a-e])[】\]]", text)
    return m.group(1) if m else None


def align_by_anchors(cn_paras, orig_paras):
    """Align Chinese paragraphs with original-language paragraphs using Stephanus/Bekker anchors."""
    if not orig_paras:
        return [""] * len(cn_paras)

    # Flatten original text and index anchor positions
    orig_joined = "\n\n".join(orig_paras)
    # Build map of anchor -> char offset in orig_joined
    orig_anchors = []
    for m in re.finditer(r"\[(\d{1,4}[a-e])\]", orig_joined):
        orig_anchors.append((m.group(1), m.start()))

    if len(orig_anchors) < 3:
        return align_proportional(cn_paras, orig_paras)

    anchor_pos = {}
    for code, pos in orig_anchors:
        if code not in anchor_pos:
            anchor_pos[code] = pos

    # For each CN para, find its first anchor and next available anchor
    cn_anchors = [extract_anchor(p["text"]) for p in cn_paras]
    # Collect matched anchor indices
    matched = []
    for idx, code in enumerate(cn_anchors):
        if code and code in anchor_pos:
            matched.append((idx, anchor_pos[code]))

    if len(matched) < 2:
        return align_proportional(cn_paras, orig_paras)

    # Ensure monotonic offsets
    mono = []
    last_pos = -1
    for idx, pos in matched:
        if pos >= last_pos:
            mono.append((idx, pos))
            last_pos = pos

    # Slice original text between anchor offsets and distribute proportionally within each anchor span
    result = [""] * len(cn_paras)
    spans = []
    # Before first anchor
    if mono[0][0] > 0:
        spans.append((0, mono[0][0], 0, mono[0][1]))
    for i in range(len(mono)):
        start_idx, start_pos = mono[i]
        end_idx = mono[i + 1][0] if i + 1 < len(mono) else len(cn_paras)
        end_pos = mono[i + 1][1] if i + 1 < len(mono) else len(orig_joined)
        spans.append((start_idx, end_idx, start_pos, end_pos))

    for s_idx, e_idx, s_pos, e_pos in spans:
        slice_txt = orig_joined[s_pos:e_pos].strip()
        sub_orig = [x.strip() for x in slice_txt.split("\n\n") if x.strip()]
        sub_cn = cn_paras[s_idx:e_idx]
        aligned = align_proportional(sub_cn, sub_orig)
        for k, val in enumerate(aligned):
            result[s_idx + k] = val
    return result


def calibrate_book_geometry(pages):
    """Estimate per-book left margin, body font height, and footnote font height from PDFKit lines."""
    fn_re = re.compile(r"^\[\d+\]\s*【")
    xs, body_hs, fn_hs = [], [], []
    sample_pages = pages[3:min(len(pages), 35)] or pages
    for pg in sample_pages:
        h_pg = pg.get("height", 841.0)
        for l in pg.get("lines") or []:
            st = l["text"].strip()
            if not st:
                continue
            if fn_re.match(st):
                fn_hs.append(l["h"])
            elif len(st) >= 22 and 90 < l["y"] < h_pg - 70 and not st.startswith("["):
                xs.append(l["x"])
                body_hs.append(l["h"])
    left_x = sorted(xs)[max(0, int(len(xs) * 0.1))] if xs else 70.9
    body_h = sorted(body_hs)[len(body_hs) // 2] if body_hs else 16.8
    fn_h = sorted(fn_hs)[len(fn_hs) // 2] if fn_hs else body_h * 0.85
    return left_x, body_h, fn_h


def pages_to_paragraphs_geom(page_objs, book_title, chapter_title, left_x, body_h, fn_h):
    """Reconstruct exact natural paragraphs and footnotes using PDFKit (x, y, h) line geometry."""
    fn_tag_re = re.compile(r"^\[(\d+)\]\s*(【[^】]{1,14}】.*)$")
    fn_any_re = re.compile(r"^\[(\d+)\]\s+(.+)$")
    page_num_re = re.compile(r"^(\d+|[ivxlcdm]+)$", re.I)

    # Footnote threshold sits strictly between footnote height and body height (and below block-quote height)
    fn_thresh = min(fn_h + 0.45, body_h - 0.65)
    indent_x = left_x + 12.0
    bq_h_max = body_h - 0.65
    clean_bt = re.sub(r"\s+", "", book_title.replace("《", "").replace("》", ""))
    ch_ns = re.sub(r"\s+", "", chapter_title)

    paras = []
    all_footnotes = {}
    cur = ""
    prev_was_bq = False
    open_fn_key = None  # key of footnote continuing across page break

    def flush():
        nonlocal cur
        t = cur.strip()
        if t:
            paras.append(t)
        cur = ""

    for idx_pg, pg in enumerate(page_objs):
        pg_num = pg["page"]
        pg_h = pg.get("height", 841.0)
        lines = pg.get("lines") or []
        in_fn = False
        cur_fn_num = None
        seen_body = (idx_pg > 0)
        prev_y = None
        prev_body_y = None

        # Compute typical body line step for this page
        steps = []
        for a, b in zip(lines, lines[1:]):
            dy = a["y"] - b["y"]
            if 10.0 < dy < 26.0 and a["h"] >= body_h - 0.5 and b["h"] >= body_h - 0.5:
                steps.append(dy)
        line_step = sorted(steps)[len(steps) // 2] if steps else (body_h * 1.15)
        big_gap_thresh = max(line_step * 1.38, body_h * 1.55)

        for idx_ln, ln in enumerate(lines):
            st = ln["text"].strip()
            if not st:
                continue
            x, y, h = ln["x"], ln["y"], ln["h"]

            # 1. Drop running header at very top of page
            st_ns = re.sub(r"\s+", "", st)
            if y >= pg_h - 65.0 and (
                h <= body_h * 0.92
                or st_ns == f"《{clean_bt}》"
                or st_ns == clean_bt
                or st_ns == ch_ns
                or (3 <= len(st_ns) <= 44 and (st_ns in ch_ns or ch_ns.startswith(st_ns)))
            ):
                continue

            # 2. Drop bottom page number
            if y <= 55.0 and page_num_re.match(st):
                continue

            # 3. Drop chapter title / English subtitle at top of chapter opening page
            if idx_pg == 0 and not seen_body:
                is_title_like = (
                    h >= body_h * 1.08
                    or st_ns == ch_ns
                    or (len(st_ns) < 36 and st_ns in ch_ns)
                    or (y > pg_h * 0.72 and not re.search(r"[\u4e00-\u9fa5]", st))
                )
                if is_title_like:
                    continue

            # 4. Footnote zone detection (explicit [n] 【...】 OR smaller footnote font below body)
            m_tag = fn_tag_re.match(st)
            m_any = fn_any_re.match(st) if in_fn else None
            is_smaller_fn = (
                seen_body
                and h <= fn_thresh
                and (
                    in_fn
                    or (prev_body_y is not None and (prev_body_y - y) >= line_step * 1.15)
                    or (y < pg_h * 0.45 and open_fn_key is not None)
                )
            )

            if m_tag:
                in_fn = True
                cur_fn_num = m_tag.group(1)
                norm_fn = re.sub(
                    r"【\s*([^】]+?)\s*】",
                    lambda mm: "【" + re.sub(r"\s+", "", mm.group(1)) + "】",
                    m_tag.group(2).strip(),
                    count=1,
                )
                all_footnotes[f"{pg_num}:{cur_fn_num}"] = (cur_fn_num, norm_fn)
                all_footnotes[cur_fn_num] = norm_fn
                open_fn_key = cur_fn_num
                continue
            elif m_any:
                cur_fn_num = m_any.group(1)
                val = m_any.group(2).strip()
                all_footnotes[f"{pg_num}:{cur_fn_num}"] = (cur_fn_num, val)
                all_footnotes[cur_fn_num] = val
                open_fn_key = cur_fn_num
                continue
            elif in_fn or is_smaller_fn:
                in_fn = True
                target_k = cur_fn_num or open_fn_key
                if target_k and target_k in all_footnotes and isinstance(all_footnotes[target_k], str):
                    all_footnotes[target_k] = smart_join_cn(all_footnotes[target_k], st)
                continue

            # 5. Body text line
            seen_body = True
            # Attach stray 1-2 char punctuation lines
            if cur and len(st) <= 2 and all(ch in "。？！…」』”：；，、.,!?;:）)" for ch in st):
                cur = cur.rstrip() + st
                prev_y = y
                prev_body_y = y
                continue

            # Merge epigraph attribution (e.g. "——阿克顿勋爵[2]", right-indented) onto preceding epigraph & flush
            if st.startswith("——") and len(st) <= 44 and x >= left_x + 55.0 and len(cur) <= 240:
                cur = (cur.rstrip() + " " + st).strip()
                flush()
                prev_y = y
                prev_body_y = y
                prev_was_bq = False
                continue

            is_big_gap = (prev_y is not None and (prev_y - y) >= big_gap_thresh)
            # Block quote lines stay indented at ~left_x+24pt across ALL lines, usually slightly smaller font
            # (or occasionally raised by a superscript like [10] while continuing prev_was_bq without a big gap)
            is_bq_line = (
                x >= indent_x
                and (
                    (h <= bq_h_max and h > fn_thresh)
                    or (prev_was_bq and not is_big_gap and y < pg_h - 80)
                )
            )
            is_normal_indent = (x >= indent_x and not is_bq_line)

            if not cur:
                cur = st
            elif is_normal_indent or is_big_gap or (is_bq_line != prev_was_bq):
                flush()
                cur = st
            else:
                cur = smart_join_cn(cur, st)

            prev_y = y
            prev_body_y = y
            prev_was_bq = is_bq_line

        # Check if footnote at end of page is complete
        if open_fn_key and open_fn_key in all_footnotes and isinstance(all_footnotes[open_fn_key], str):
            fv = all_footnotes[open_fn_key].strip()
            if fv and fv[-1] in set("。？！…」』”〕】.)") and fv.count("〔") <= fv.count("〕"):
                open_fn_key = None

    flush()

    # Attach footnotes referenced as [n] in each paragraph
    attached = []
    for p in paras:
        refs = re.findall(r"\[(\d+)\]", p)
        p_fns = []
        seen = set()
        for r in refs:
            if r not in seen and r in all_footnotes and isinstance(all_footnotes[r], str):
                seen.add(r)
                p_fns.append({"num": int(r), "text": all_footnotes[r]})
        attached.append({"text": p, "footnotes": p_fns})
    return attached


def align_proportional(cn_paras, orig_paras):
    """Align original paragraphs to Chinese paragraphs using Gale-Church DP length matching (fallback to proportional)."""
    n_cn = len(cn_paras)
    if n_cn == 0:
        return []
    if not orig_paras:
        return [""] * n_cn
    if len(orig_paras) == n_cn:
        return list(orig_paras)

    n_orig = len(orig_paras)
    # Use Gale-Church DP monotonic alignment (1-1, 1-2, 2-1, 1-3, 3-1) when counts are reasonably close
    if n_cn <= 140 and n_orig <= 180 and abs(n_cn - n_orig) <= max(20, int(max(n_cn, n_orig) * 0.5)):
        cn_lens = [max(12, len(p["text"])) for p in cn_paras]
        orig_lens = [max(12, len(o)) for o in orig_paras]
        ratio = sum(cn_lens) / max(1, sum(orig_lens))

        def match_cost(lc, lo, dc, do):
            expected_c = lo * ratio
            diff = abs(lc - expected_c)
            norm = diff / max(20.0, (expected_c ** 0.5) * 4.0)
            # Mild prior penalty for non-1:1 beads so 1:1 is preferred when lengths agree
            bead_pen = 0.0 if (dc == 1 and do == 1) else (0.45 if dc + do == 3 else 1.1)
            return norm * norm + bead_pen

        INF = 1e18
        dp = [[INF] * (n_orig + 1) for _ in range(n_cn + 1)]
        back = [[None] * (n_orig + 1) for _ in range(n_cn + 1)]
        dp[0][0] = 0.0
        beads = [(1, 1), (1, 2), (2, 1), (1, 3), (3, 1)]

        for i in range(n_cn + 1):
            for j in range(n_orig + 1):
                cur_c = dp[i][j]
                if cur_c >= INF:
                    continue
                for dc, do in beads:
                    ni, nj = i + dc, j + do
                    if ni <= n_cn and nj <= n_orig:
                        lc = sum(cn_lens[i:ni])
                        lo = sum(orig_lens[j:nj])
                        nc = cur_c + match_cost(lc, lo, dc, do)
                        if nc < dp[ni][nj]:
                            dp[ni][nj] = nc
                            back[ni][nj] = (i, j)

        if dp[n_cn][n_orig] < INF:
            path = []
            ci, cj = n_cn, n_orig
            while ci > 0 or cj > 0:
                pi, pj = back[ci][cj]
                path.append((pi, ci, pj, cj))
                ci, cj = pi, pj
            path.reverse()

            result = [""] * n_cn
            for pi, ci, pj, cj in path:
                dc, do = ci - pi, cj - pj
                joined_o = " ".join(orig_paras[pj:cj])
                if dc == 1:
                    result[pi] = joined_o
                else:
                    # Split joined_o across dc Chinese paragraphs at sentence boundaries by relative CN length
                    sents = [s.strip() for s in re.split(r"(?<=[.?!;·])\s+", joined_o) if s.strip()]
                    if len(sents) >= dc:
                        sub_cn_lens = cn_lens[pi:ci]
                        sub_tot_c = sum(sub_cn_lens)
                        s_lens = [max(5, len(s)) for s in sents]
                        s_tot = sum(s_lens)
                        buckets = [[] for _ in range(dc)]
                        bounds = []
                        ca = 0
                        for l in sub_cn_lens:
                            ca += l
                            bounds.append(ca / sub_tot_c)
                        ptr = 0
                        sa = 0
                        for s_txt, sl in zip(sents, s_lens):
                            mid = (sa + sl * 0.5) / s_tot
                            sa += sl
                            while ptr < dc - 1 and mid > bounds[ptr]:
                                ptr += 1
                            buckets[ptr].append(s_txt)
                        for k in range(dc):
                            result[pi + k] = " ".join(buckets[k]) if buckets[k] else joined_o
                    else:
                        for k in range(dc):
                            result[pi + k] = joined_o
            return result

    # Fallback: proportional alignment for large count mismatches (e.g. dialogue-heavy Greek texts)
    work_orig = list(orig_paras)
    if len(work_orig) < n_cn:
        expanded = []
        for op in work_orig:
            if len(op) > 220:
                sents = re.split(r"(?<=[.?!;·])\s+", op)
                expanded.extend([s.strip() for s in sents if s.strip()])
            else:
                expanded.append(op)
        if len(expanded) > len(work_orig):
            work_orig = expanded

    cn_lens = [max(10, len(p["text"])) for p in cn_paras]
    cn_total = sum(cn_lens)
    orig_lens = [max(10, len(o)) for o in work_orig]
    orig_total = sum(orig_lens)

    # Cumulative ratio of each original unit
    orig_cum = []
    acc = 0
    for l in orig_lens:
        orig_cum.append((acc + l * 0.5) / orig_total)
        acc += l

    buckets = [[] for _ in range(n_cn)]
    cn_bounds = []
    c_acc = 0
    for l in cn_lens:
        c_acc += l
        cn_bounds.append(c_acc / cn_total)

    ptr = 0
    for o_idx, o_mid in enumerate(orig_cum):
        while ptr < n_cn - 1 and o_mid > cn_bounds[ptr]:
            ptr += 1
        buckets[ptr].append(work_orig[o_idx])

    result = []
    for i in range(n_cn):
        if buckets[i]:
            result.append(" ".join(buckets[i]))
        else:
            # Borrow closest non-empty neighbor snippet indicator or split
            idx_est = min(len(work_orig) - 1, int((i / max(1, n_cn)) * len(work_orig)))
            result.append(work_orig[idx_est])
    return result


def parse_glossary_md():
    """Parse both real glossary markdown files into structured glossary terms per glossary_key."""
    terms_by_key = {}

    # 1. 哲学著作术语翻译对照表（第一批）.md
    p1 = BASE_TRANS / "哲学著作术语翻译对照表（第一批）.md"
    txt1 = p1.read_text(encoding="utf-8")
    cur_key = None
    for ln in txt1.splitlines():
        sec_m = re.match(r"<!--\s*SECTION:\s*(\w+)\s*-->", ln)
        if sec_m:
            cur_key = sec_m.group(1)
            terms_by_key.setdefault(cur_key, [])
            continue
        if cur_key and ln.startswith("|") and not ln.startswith("| 原文") and not ln.startswith("| :---"):
            cols = [c.strip() for c in ln.strip("|").split("|")]
            if len(cols) >= 3 and cols[0] and cols[1]:
                if "常用古希腊专名" in cols[0] or "核心人物与专名" in cols[0] or "重要人物与专名" in cols[0]:
                    continue
                terms_by_key[cur_key].append({
                    "original_term": cols[0],
                    "standard_translation": cols[1],
                    "rationale": cols[2],
                    "category": "核心术语",
                    "is_locked": 1
                })

    # 2. 柏拉图著作术语翻译对照表.md
    p2 = BASE_TRANS / "柏拉图著作术语翻译对照表.md"
    txt2 = p2.read_text(encoding="utf-8")
    plato_terms = []
    cur_cat = "核心术语"
    for ln in txt2.splitlines():
        if ln.startswith("## "):
            if "核心哲学" in ln:
                cur_cat = "哲学概念"
            elif "城邦制度" in ln:
                cur_cat = "历史称谓与制度"
            elif "对话出场人物" in ln or "古典诗人" in ln:
                cur_cat = "人名"
            elif "神祇" in ln:
                cur_cat = "神话与典故"
            elif "地名" in ln:
                cur_cat = "地名"
            continue
        if ln.startswith("|") and not ln.startswith("| 古希腊语原文") and not ln.startswith("| :---"):
            cols = [c.strip() for c in ln.strip("|").split("|")]
            if len(cols) >= 3 and cols[0] and cols[1]:
                plato_terms.append({
                    "original_term": cols[0],
                    "standard_translation": cols[1],
                    "rationale": cols[2],
                    "category": cur_cat,
                    "is_locked": 1
                })
    terms_by_key["plato"] = plato_terms

    # 3. Curated core terms for Benjamin & Hayek (extracted from their 凡例 & review report)
    terms_by_key["benjamin"] = [
        {"original_term": "Trauerspiel", "standard_translation": "悲悼剧", "rationale": "本雅明核心美学类型词，严格区别于古希腊 Tragödie（悲剧）；书名及全书定译“悲悼剧”。", "category": "核心术语", "is_locked": 1},
        {"original_term": "Tragödie", "standard_translation": "悲剧", "rationale": "古希腊神话英雄之悲剧，与巴洛克历史尘世之“悲悼剧”构成全书核心对举。", "category": "核心术语", "is_locked": 1},
        {"original_term": "Ursprung", "standard_translation": "起源", "rationale": "非发生学意义上的 Entstehung（发生/起源过程），而是“生成之流中的漩涡”，兼含复原与未完成性。", "category": "哲学概念", "is_locked": 1},
        {"original_term": "Allegorie", "standard_translation": "寓言", "rationale": "与古典主义 Symbol（象征）对举，指向废墟、碎片与历史死亡意象中的救赎辩证法。", "category": "核心术语", "is_locked": 1},
        {"original_term": "Darstellung", "standard_translation": "呈现", "rationale": "《认识批判序言》核心方法论概念，哲学著述的根本问题即真理的“呈现”而非体系演绎。", "category": "哲学概念", "is_locked": 1},
        {"original_term": "Konstellation", "standard_translation": "星丛", "rationale": "“理念之于事物，犹如星丛之于星辰”，本雅明认识论经典隐喻。", "category": "重复意象", "is_locked": 1},
        {"original_term": "Souverän", "standard_translation": "主权者", "rationale": "巴洛克悲悼剧核心角色，处于暴君与殉道者两极张力之中（回应施米特《政治神学》）。", "category": "历史称谓与制度", "is_locked": 1},
        {"original_term": "Melancholie / Trauer", "standard_translation": "忧郁 / 悲悼", "rationale": "巴洛克主体面对去神圣化尘世历史的核心情调。", "category": "哲学概念", "is_locked": 1},
        {"original_term": "Intrige", "standard_translation": "阴谋情节", "rationale": "宫廷阴谋家推动戏剧场景组织的动力，德国悲悼剧在此逊于西班牙卡尔德隆。", "category": "核心术语", "is_locked": 0},
    ]
    terms_by_key["hayek"] = [
        {"original_term": "serfdom", "standard_translation": "奴役", "rationale": "书名定译《通往奴役之路》，呼应托克维尔“通向奴役之路”之警语。", "category": "核心术语", "is_locked": 1},
        {"original_term": "Rule of Law", "standard_translation": "法治", "rationale": "第六章核心概念：政府受事先公布之普遍规则约束，严别于形式合法的任意专断。", "category": "核心术语", "is_locked": 1},
        {"original_term": "collectivism", "standard_translation": "集体主义", "rationale": "涵盖一切以单一社会目标统筹全部资源的计划体制，与个人主义相对。", "category": "哲学概念", "is_locked": 1},
        {"original_term": "central planning", "standard_translation": "中央计划", "rationale": "指由中央权威取代竞争性价格机制对经济活动进行的全面指令性安排。", "category": "核心术语", "is_locked": 1},
        {"original_term": "spontaneous order / competition", "standard_translation": "自发秩序 / 竞争", "rationale": "市场分散知识协调机制的核心表述。", "category": "哲学概念", "is_locked": 1},
        {"original_term": "Who, Whom?", "standard_translation": "谁战胜谁？ / 谁支配谁？", "rationale": "第八章标题（源自列宁名言），存在“谁战胜谁”与“谁支配谁”两种候选译法，待社区讨论确认。", "category": "核心术语", "is_locked": 0},
        {"original_term": "totalitarianism", "standard_translation": "极权主义", "rationale": "国家权力全面吞噬个人私域与道德判断的政治体制。", "category": "哲学概念", "is_locked": 1},
        {"original_term": "Power tends to corrupt", "standard_translation": "权力往往使人腐化", "rationale": "第十章阿克顿勋爵题辞，审校建议统一保留 tends to 的倾向限定及“使人腐化”的及物语义。", "category": "重复意象", "is_locked": 0},
    ]
    return terms_by_key


def parse_review_report():
    """Parse all 34 real review items from 译著审校报告_副本.md."""
    rp = BASE_TRANS / "译著审校报告_副本.md"
    txt = rp.read_text(encoding="utf-8")
    items = []
    cur_section = ""
    section_to_slug = {
        "游叙弗伦": ("euthyphro-apology-crito", "游叙弗伦"),
        "苏格拉底的申辩": ("euthyphro-apology-crito", "苏格拉底的申辩"),
        "克力同": ("euthyphro-apology-crito", "克力同"),
        "理想国": ("republic", "理想国"),
        "德国悲悼剧的起源": ("origin-german-tragic-drama", "德国悲悼剧的起源"),
        "通往奴役之路": ("road-to-serfdom", "通往奴役之路"),
    }

    blocks = re.split(r"\n(?=## |### )", txt)
    for b in blocks:
        if b.startswith("## "):
            for k in section_to_slug:
                if k in b.splitlines()[0]:
                    cur_section = k
                    break
        elif b.startswith("### ") and cur_section:
            lines = b.strip().splitlines()
            hdr = lines[0].replace("### ", "").strip()
            body = "\n".join(lines[1:]).strip()
            # Parse header like "5. 第 35 页 · 33a · 优先 · 「吝惜拒绝」使意思反转"
            m = re.match(r"(\d+)\.\s*(.+)", hdr)
            num = int(m.group(1)) if m else len(items) + 1
            parts = [p.strip() for p in (m.group(2) if m else hdr).split("·")]
            priority = "复核"
            for p in parts:
                if "优先" in p:
                    priority = "优先"
                elif "润色" in p:
                    priority = "润色"
                elif "复核" in p:
                    priority = "复核"
            title = parts[-1] if parts else hdr
            anchor_m = re.search(r"(\d{1,3}[a-e])", hdr)
            anchor = anchor_m.group(1) if anchor_m else None

            # Extract quoted original translation and suggested translation
            orig_tr_m = re.search(r"原译「([^」]+)」", body)
            orig_tr = orig_tr_m.group(1) if orig_tr_m else ""
            sug_m = re.search(r"建议(?:译作|前句译作|连读为|与上句连读，译作|连同前句收束为|三处统一为)「([^」]+)」", body)
            sug_tr = sug_m.group(1) if sug_m else ""

            reason_cat = "修正误译" if priority == "优先" else ("优化现代汉语语体" if priority == "润色" else "统一术语")
            slug, sec_label = section_to_slug[cur_section]
            items.append({
                "num": num,
                "book_slug": slug,
                "section_label": sec_label,
                "header": hdr,
                "title": title,
                "priority": priority,
                "anchor": anchor,
                "orig_quote": orig_tr,
                "suggested_quote": sug_tr,
                "reason_category": reason_cat,
                "analysis": body
            })
    return items


def main():
    raw_pdfs = json.loads((DATA_DIR / "raw_pdfs.json").read_text(encoding="utf-8"))
    pdf_by_name = {b["filename"]: b for b in raw_pdfs}

    glossaries = parse_glossary_md()
    reviews = parse_review_report()

    corpus_books = []
    total_chapters = 0
    total_paragraphs = 0

    for meta in BOOKS_META:
        raw = pdf_by_name[meta["pdf"]]
        pages = raw["pages"]
        # Extract 凡例与译注说明 from page 2 (and page 3 if it spills)
        style_guide = ""
        if len(pages) >= 2:
            p2 = pages[1]["text"]
            p2_lines = [l.strip() for l in p2.splitlines() if l.strip() and not re.match(r"^[ivx\d]+$", l.strip(), re.I)]
            style_guide = "\n".join(p2_lines)

        # Build chapter page ranges from L1 outlines (excluding 附录)
        l1 = [o for o in raw["outline"] if o["level"] == 1]
        chapters_spec = []
        for idx, o in enumerate(l1):
            if "附录" in o["title"] or "术语与专名" in o["title"]:
                continue
            start_p = o["page"]
            end_p = (l1[idx + 1]["page"] - 1) if idx + 1 < len(l1) else raw["pageCount"]
            if end_p >= start_p:
                chapters_spec.append({"title": o["title"], "start_page": start_p, "end_page": end_p})

        # Extract EPUB original text sections (with per-book chapter-structure normalization)
        epub_sections = extract_epub_paragraphs(meta["epub"])
        if meta["slug"] == "road-to-serfdom":
            # Drop the trailing APPENDIX section (epub_c35) so the 17 chapters (Introduction + Ch 1..16) map 1-to-1!
            epub_sections = [s for s in epub_sections if "c35" not in s["file"] and not (s["paragraphs"] and s["paragraphs"][0].startswith("APPENDIX"))]
        elif meta["slug"] == "meditations-descartes" and len(epub_sections) == 9:
            # Merge Epistola + Praefatio + Synopsis into Chapter 1 to match CN's 7 chapters 1-to-1
            merged_front = {
                "file": epub_sections[0]["file"],
                "title": "Epistola + Praefatio + Synopsis",
                "paragraphs": epub_sections[0]["paragraphs"] + epub_sections[1]["paragraphs"] + epub_sections[2]["paragraphs"],
            }
            epub_sections = [merged_front] + epub_sections[3:]
        elif meta["slug"] == "man-a-machine" and len(epub_sections) >= 4:
            # Merge Avertissement + Dedicace into Ch 1 and L'Homme machine into Ch 2
            epub_sections = [
                {"file": epub_sections[1]["file"], "title": "Avertissement + Dedicace", "paragraphs": epub_sections[1]["paragraphs"] + epub_sections[2]["paragraphs"]},
                epub_sections[3],
            ]
        elif meta["slug"] == "critique-practical-reason" and len(epub_sections) >= 8:
            # Drop PG title/author front matter (0, 1) and Paul Natorp editorial apparatus (7)
            epub_sections = epub_sections[2:7]

        # Flatten all EPUB original paragraphs for proportional/anchor slicing across chapters
        all_orig_paras = []
        for sec in epub_sections:
            all_orig_paras.extend(sec["paragraphs"])

        # Calibrate PDFKit line geometry once per book; only use indent-based geom parser on PDFs that actually indent paragraphs
        has_lines = bool(pages and any(p.get("lines") for p in pages[:5]))
        left_x, body_h, fn_h = calibrate_book_geometry(pages) if has_lines else (70.9, 16.8, 14.0)
        indent_hits = sum(
            1
            for pg in pages[3:min(len(pages), 20)]
            for l in (pg.get("lines") or [])
            if abs(l["x"] - (left_x + 24.0)) <= 4.0 and l["h"] >= body_h - 0.5 and 80 < l["y"] < pg.get("height", 841.0) - 70
        )
        use_geom = has_lines and meta["anchor_mode"] == "proportional" and indent_hits >= 25

        # Parse all chapters' Chinese paragraphs first
        cn_chapters = []
        for ch_idx, ch in enumerate(chapters_spec):
            if use_geom:
                pg_objs = [p for p in pages if ch["start_page"] <= p["page"] <= ch["end_page"]]
                parsed_paras = pages_to_paragraphs_geom(pg_objs, meta["title"], ch["title"], left_x, body_h, fn_h)
            else:
                pg_blocks = [(p["page"], p["text"]) for p in pages if ch["start_page"] <= p["page"] <= ch["end_page"]]
                parsed_paras = pages_to_paragraphs(pg_blocks, meta["title"], ch["title"])
            if not parsed_paras:
                continue
            cn_chapters.append({
                "index": ch_idx + 1,
                "title": ch["title"],
                "start_page": ch["start_page"],
                "end_page": ch["end_page"],
                "cn_paras": parsed_paras
            })

        # Align original text to chapters
        # If epub_sections count matches cn_chapters closely (within +-1 after skipping title section), map 1-to-1; else align over full book!
        usable_epub = [s for s in epub_sections if len(s["paragraphs"]) >= 3]
        if len(usable_epub) == len(cn_chapters):
            for ch, esec in zip(cn_chapters, usable_epub):
                if meta["anchor_mode"] in ("stephanus", "bekker"):
                    orig_aligned = align_by_anchors(ch["cn_paras"], esec["paragraphs"])
                else:
                    orig_aligned = align_proportional(ch["cn_paras"], esec["paragraphs"])
                ch["orig_aligned"] = orig_aligned
        else:
            # Flatten CN across chapters, align full book, then slice back!
            flat_cn = [p for ch in cn_chapters for p in ch["cn_paras"]]
            if meta["anchor_mode"] in ("stephanus", "bekker"):
                flat_orig = align_by_anchors(flat_cn, all_orig_paras)
            else:
                flat_orig = align_proportional(flat_cn, all_orig_paras)
            cursor = 0
            for ch in cn_chapters:
                cnt = len(ch["cn_paras"])
                ch["orig_aligned"] = flat_orig[cursor:cursor + cnt]
                cursor += cnt

        # Assemble final chapters
        final_chapters = []
        for ch in cn_chapters:
            paras_out = []
            for p_idx, (cp, op) in enumerate(zip(ch["cn_paras"], ch["orig_aligned"])):
                anchor = extract_anchor(cp["text"])
                paras_out.append({
                    "para_index": p_idx + 1,
                    "anchor": anchor,
                    "original_text": op,
                    "ai_draft": cp["text"],
                    "footnotes": cp["footnotes"]
                })
            final_chapters.append({
                "chapter_index": ch["index"],
                "title": ch["title"],
                "start_page": ch["start_page"],
                "end_page": ch["end_page"],
                "paragraphs": paras_out
            })
            total_paragraphs += len(paras_out)
        total_chapters += len(final_chapters)

        book_terms = glossaries.get(meta["glossary_key"], [])

        corpus_books.append({
            **meta,
            "page_count": raw["pageCount"],
            "style_guide": style_guide,
            "chapters": final_chapters,
            "glossary": book_terms
        })
        print(f"[OK] {meta['title']}: {len(final_chapters)} chapters, {sum(len(c['paragraphs']) for c in final_chapters)} paras, {len(book_terms)} glossary terms")

    out = {
        "books": corpus_books,
        "review_items": reviews
    }
    out_path = DATA_DIR / "corpus.json"
    out_path.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(f"\nDONE! {len(corpus_books)} books, {total_chapters} chapters, {total_paragraphs} aligned paragraphs, {len(reviews)} review items -> {out_path} ({out_path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
