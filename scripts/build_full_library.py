#!/usr/bin/env python3
"""
Builds the unified full-library corpus combining:
1. All 14 already-translated books (preserving full aligned bilingual translations, footnotes, style guides, glossaries, review items).
2. All 77 untranslated original-language books from `/Users/yang/my projects/books/原著书库`
   (EPUBs + text-layer PDFs + graceful catalog entries for scan-only PDFs),
   strictly WITHOUT AI translation (ai_draft = "", current_translation = "").

Outputs:
- platform/data/corpus.json (unified full corpus for SQLite & Supabase import scripts)
- platform/public/corpus/<slug>.json (per-book static shard for instant cloud reading & 1-click admin DB sync)
- platform/public/corpus/manifest.json (lightweight index of all books)
"""
import csv
import html as html_lib
import json
import os
import re
import shutil
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

BASE_TRANS = Path("/Users/yang/my projects/translation")
PLATFORM_DIR = BASE_TRANS / "platform"
DATA_DIR = PLATFORM_DIR / "data"
PUBLIC_CORPUS_DIR = PLATFORM_DIR / "public" / "corpus"
ORIG_ROOT = Path("/Users/yang/my projects/books/原著书库")
PDF_EXTRACTED_PATH = Path("/tmp/pdf_extracted.json")

TRANSLATED_SNAPSHOT = DATA_DIR / "corpus_translated_14.json"
CORPUS_OUT = DATA_DIR / "corpus.json"

CATEGORY_MAP = {
    "01哲学": "哲学",
    "02政法": "政法",
    "03经济": "经济",
    "04历史地理": "历史地理",
}

COVER_PALETTES = {
    "01哲学": ["#284664", "#364958", "#3D314A", "#2E5266", "#4A5759", "#5B342E", "#3B5949", "#4B3F72"],
    "02政法": ["#1E3A5F", "#2B4C3F", "#3A405A", "#4A3B32", "#264653", "#5C374C", "#2F4858", "#3F4E4F"],
    "03经济": ["#3A5A40", "#5F4B32", "#2C4A52", "#6B4E3D", "#344E41", "#4F5D2F", "#583E2E", "#2D4739"],
    "04历史地理": ["#6D2E46", "#7C2D26", "#5E3023", "#4A314D", "#6B3E26", "#523A28", "#61304B", "#703D31"],
}

# Rich scholarly metadata for untranslated books keyed by (分类, 书名)
BOOK_EXTRAS = {
    ("01哲学", "新工具"): ("novum-organum", "Novum Organum", "Francis Bacon", "1561 — 1626", "近代早期（17世纪）"),
    ("01哲学", "培根论说文集"): ("bacon-essays", "The Essays & Wisdom of the Ancients", "Francis Bacon", "1561 — 1626", "近代早期（17世纪）"),
    ("01哲学", "谈谈方法"): ("discourse-on-method", "Discours de la méthode", "René Descartes", "1596 — 1650", "近代早期（17世纪）"),
    ("01哲学", "人类理解论"): ("essay-concerning-human-understanding", "An Essay Concerning Human Understanding", "John Locke", "1632 — 1704", "近代早期（17世纪）"),
    ("01哲学", "人性论"): ("treatise-of-human-nature", "A Treatise of Human Nature", "David Hume", "1711 — 1776", "启蒙时代（18世纪）"),
    ("01哲学", "纯粹理性批判"): ("critique-of-pure-reason", "Kritik der reinen Vernunft (A/B)", "Immanuel Kant", "1724 — 1804", "启蒙时代（18世纪）"),
    ("01哲学", "判断力批判"): ("critique-of-judgment", "Kritik der Urteilskraft", "Immanuel Kant", "1724 — 1804", "启蒙时代（18世纪）"),
    ("01哲学", "小逻辑"): ("encyclopaedia-logic", "Enzyklopädie der philosophischen Wissenschaften", "G. W. F. Hegel", "1770 — 1831", "19世纪"),
    ("01哲学", "精神现象学"): ("phenomenology-of-spirit", "Phänomenologie des Geistes", "G. W. F. Hegel", "1770 — 1831", "19世纪"),
    ("01哲学", "作为意志和表象的世界"): ("world-as-will-and-representation", "Die Welt als Wille und Vorstellung", "Arthur Schopenhauer", "1788 — 1860", "19世纪"),
    ("01哲学", "伦理学的两个基本问题"): ("two-basic-problems-of-ethics", "Die beiden Grundprobleme der Ethik", "Arthur Schopenhauer", "1788 — 1860", "19世纪"),
    ("01哲学", "权力意志"): ("will-to-power", "Der Wille zur Macht", "Friedrich Nietzsche", "1844 — 1900", "19世纪"),
    ("01哲学", "科学与假设"): ("science-and-hypothesis", "La Science et l’Hypothèse", "Henri Poincaré", "1854 — 1912", "20世纪"),
    ("01哲学", "数理哲学导论"): ("intro-mathematical-philosophy", "Introduction to Mathematical Philosophy", "Bertrand Russell", "1872 — 1970", "20世纪"),
    ("01哲学", "逻辑哲学论"): ("tractatus-logico-philosophicus", "Logisch-Philosophische Abhandlung / Tractatus", "Ludwig Wittgenstein", "1889 — 1951", "20世纪"),
    ("01哲学", "精神分析引论"): ("intro-lectures-psychoanalysis", "Vorlesungen zur Einführung in die Psychoanalyse", "Sigmund Freud", "1856 — 1939", "20世纪"),
    ("01哲学", "自然的体系"): ("system-of-nature", "Système de la nature", "Baron d’Holbach", "1723 — 1789", "启蒙时代（18世纪）"),
    ("01哲学", "论学者的使命 人的使命"): ("vocation-of-man-and-scholar", "Die Bestimmung des Gelehrten · Die Bestimmung des Menschen", "Johann Gottlieb Fichte", "1762 — 1814", "19世纪"),
    ("01哲学", "薄伽梵歌"): ("bhagavad-gita", "श्रीमद्भगवद्गीता (Bhagavad Gītā)", "Mahābhārata Tradition", "古典印度", "古典时代"),
    ("02政法", "政治学"): ("politics-aristotle", "Πολιτικά", "Ἀριστοτέλης (Aristotle)", "前 384 — 前 322", "古希腊"),
    ("02政法", "乌托邦"): ("utopia", "De optimo reipublicae statu deque nova insula Utopia", "Thomas More", "1478 — 1535", "文艺复兴（16世纪）"),
    ("02政法", "太阳城"): ("city-of-the-sun", "La Città del Sole", "Tommaso Campanella", "1568 — 1639", "近代早期（17世纪）"),
    ("02政法", "神学政治论"): ("theologico-political-treatise", "Tractatus theologico-politicus", "Benedictus de Spinoza", "1632 — 1677", "近代早期（17世纪）"),
    ("02政法", "政府论（上下篇）"): ("two-treatises-of-government", "Two Treatises of Government", "John Locke", "1632 — 1704", "近代早期（17世纪）"),
    ("02政法", "论法的精神"): ("spirit-of-the-laws", "De l’esprit des lois", "Montesquieu", "1689 — 1755", "启蒙时代（18世纪）"),
    ("02政法", "社会契约论"): ("social-contract", "Du contrat social", "Jean-Jacques Rousseau", "1712 — 1778", "启蒙时代（18世纪）"),
    ("02政法", "论人类不平等的起源和基础"): ("discourse-on-inequality", "Discours sur l’origine et les fondements de l’inégalité", "Jean-Jacques Rousseau", "1712 — 1778", "启蒙时代（18世纪）"),
    ("02政法", "为英国人民声辩"): ("defensio-pro-populo-anglicano", "Pro Populo Anglicano Defensio", "John Milton", "1608 — 1674", "近代早期（17世纪）"),
    ("02政法", "联邦党人文集"): ("federalist-papers", "The Federalist Papers", "Hamilton, Madison & Jay", "1787 — 1788", "启蒙时代（18世纪）"),
    ("02政法", "代议制政府"): ("considerations-representative-government", "Considerations on Representative Government", "John Stuart Mill", "1806 — 1873", "19世纪"),
    ("02政法", "论自由"): ("on-liberty", "On Liberty", "John Stuart Mill", "1806 — 1873", "19世纪"),
    ("02政法", "法哲学原理"): ("philosophy-of-right", "Grundlinien der Philosophie des Rechts", "G. W. F. Hegel", "1770 — 1831", "19世纪"),
    ("02政法", "战争论"): ("on-war", "Vom Kriege", "Carl von Clausewitz", "1780 — 1831", "19世纪"),
    ("02政法", "论美国的民主"): ("democracy-in-america", "De la démocratie en Amérique", "Alexis de Tocqueville", "1805 — 1859", "19世纪"),
    ("02政法", "旧制度与大革命"): ("old-regime-and-revolution", "L’Ancien Régime et la Révolution", "Alexis de Tocqueville", "1805 — 1859", "19世纪"),
    ("02政法", "古代法"): ("ancient-law", "Ancient Law", "Henry Sumner Maine", "1822 — 1888", "19世纪"),
    ("02政法", "论公民"): ("de-cive", "Elementa philosophica de cive", "Thomas Hobbes", "1588 — 1679", "近代早期（17世纪）"),
    ("02政法", "利维坦"): ("leviathan", "Leviathan", "Thomas Hobbes", "1588 — 1679", "近代早期（17世纪）"),
    ("02政法", "政治正义论"): ("political-justice", "An Enquiry Concerning Political Justice", "William Godwin", "1756 — 1836", "启蒙时代（18世纪）"),
    ("02政法", "傅立叶选集"): ("fourier-selected-works", "Œuvres complètes de Charles Fourier", "Charles Fourier", "1772 — 1837", "19世纪"),
    ("02政法", "劳动组织"): ("organization-of-labour", "Organisation du travail", "Louis Blanc", "1811 — 1882", "19世纪"),
    ("02政法", "论财产权"): ("of-property", "Of Property (Second Treatise, Ch. V)", "John Locke", "1632 — 1704", "近代早期（17世纪）"),
    ("03经济", "国富论"): ("wealth-of-nations", "An Inquiry into the Nature and Causes of the Wealth of Nations", "Adam Smith", "1723 — 1790", "启蒙时代（18世纪）"),
    ("03经济", "道德情操论"): ("theory-of-moral-sentiments", "The Theory of Moral Sentiments", "Adam Smith", "1723 — 1790", "启蒙时代（18世纪）"),
    ("03经济", "政治经济学及赋税原理"): ("principles-political-economy-ricardo", "On the Principles of Political Economy and Taxation", "David Ricardo", "1772 — 1823", "19世纪"),
    ("03经济", "人口原理"): ("principle-of-population", "An Essay on the Principle of Population", "Thomas Robert Malthus", "1766 — 1834", "启蒙时代（18世纪）"),
    ("03经济", "政治经济学的国民体系"): ("national-system-political-economy", "Das nationale System der politischen Ökonomie", "Friedrich List", "1789 — 1846", "19世纪"),
    ("03经济", "财富的分配"): ("distribution-of-wealth-clark", "The Distribution of Wealth", "John Bates Clark", "1847 — 1938", "19世纪"),
    ("03经济", "有闲阶级论"): ("theory-of-the-leisure-class", "The Theory of the Leisure Class", "Thorstein Veblen", "1857 — 1929", "19世纪"),
    ("03经济", "就业、利息和货币通论"): ("general-theory-keynes", "The General Theory of Employment, Interest and Money", "John Maynard Keynes", "1883 — 1946", "20世纪"),
    ("03经济", "政治经济学原理"): ("principles-political-economy-mill", "Principles of Political Economy", "John Stuart Mill", "1806 — 1873", "19世纪"),
    ("03经济", "论财富的分配"): ("essay-distribution-of-wealth-ramsay", "An Essay on the Distribution of Wealth", "George Ramsay", "1800 — 1871", "19世纪"),
    ("03经济", "穆勒政治经济学概述"): ("outlines-political-economy-chernyshevsky", "Очерки из политической экономии (по Миллю)", "Н. Г. Чернышевский", "1828 — 1889", "19世纪"),
    ("03经济", "民主财政论"): ("public-finance-democratic-process", "Public Finance in Democratic Process", "James M. Buchanan", "1919 — 2013", "20世纪"),
    ("03经济", "对劳动的迫害及其救治方案"): ("labours-wrongs-and-remedy", "Labour’s Wrongs and Labour’s Remedy", "John Francis Bray", "1809 — 1897", "19世纪"),
    ("03经济", "资本论（第一卷）"): ("das-kapital-vol1", "Das Kapital. Erster Band (1867)", "Karl Marx", "1818 — 1883", "19世纪"),
    ("03经济", "剩余价值理论"): ("theories-of-surplus-value", "Theorien über den Mehrwert (MEW 26.1–26.3)", "Karl Marx", "1818 — 1883", "19世纪"),
    ("03经济", "贫困的哲学"): ("philosophy-of-poverty", "Système des contradictions économiques ou Philosophie de la misère", "Pierre-Joseph Proudhon", "1809 — 1865", "19世纪"),
    ("03经济", "英国得自对外贸易的财富"): ("englands-treasure-forraign-trade", "England’s Treasure by Forraign Trade", "Thomas Mun", "1571 — 1641", "近代早期（17世纪）"),
    ("03经济", "谷物论"): ("grains-quesnay", "Grains (Encyclopédie, 1757)", "François Quesnay", "1694 — 1774", "启蒙时代（18世纪）"),
    ("03经济", "商业性质概论"): ("essai-nature-du-commerce", "Essai sur la nature du commerce en général", "Richard Cantillon", "约 1680 — 1734", "启蒙时代（18世纪）"),
    ("04历史地理", "希罗多德历史"): ("histories-herodotus", "Ἱστορίαι", "Ἡρόδοτος (Herodotus)", "约前 484 — 前 425", "古希腊"),
    ("04历史地理", "伯罗奔尼撒战争史"): ("peloponnesian-war", "Ἱστορίαι (Peloponnesian War)", "Θουκυδίδης (Thucydides)", "约前 460 — 前 400", "古希腊"),
    ("04历史地理", "高卢战记"): ("commentarii-de-bello-gallico", "Commentarii de bello Gallico", "Gaius Julius Caesar", "前 100 — 前 44", "古罗马"),
    ("04历史地理", "编年史"): ("annals-tacitus", "Annales", "Publius Cornelius Tacitus", "约 56 — 120", "古罗马"),
    ("04历史地理", "法兰克人史"): ("history-of-the-franks", "Historiarum Francorum libri X", "Gregorius Turonensis", "约 538 — 594", "中世纪"),
    ("04历史地理", "佛罗伦萨史"): ("florentine-histories", "Istorie fiorentine", "Niccolò Machiavelli", "1469 — 1527", "文艺复兴（16世纪）"),
    ("04历史地理", "意大利文艺复兴时期的文化"): ("civilization-renaissance-italy", "Die Cultur der Renaissance in Italien", "Jacob Burckhardt", "1818 — 1897", "19世纪"),
    ("04历史地理", "路易十四时代"): ("age-of-louis-xiv", "Le Siècle de Louis XIV", "Voltaire", "1694 — 1778", "启蒙时代（18世纪）"),
    ("04历史地理", "风俗论"): ("essay-on-manners", "Essai sur les mœurs et l’esprit des nations", "Voltaire", "1694 — 1778", "启蒙时代（18世纪）"),
    ("04历史地理", "法国革命史"): ("history-french-revolution-mignet", "Histoire de la Révolution française", "François Mignet", "1796 — 1884", "19世纪"),
    ("04历史地理", "伟大的德国农民战争"): ("great-german-peasant-war", "Großer deutscher Bauernkrieg", "Wilhelm Zimmermann", "1807 — 1878", "19世纪"),
    ("04历史地理", "古代社会"): ("ancient-society", "Ancient Society", "Lewis Henry Morgan", "1818 — 1881", "19世纪"),
    ("04历史地理", "罗马帝国衰亡史"): ("decline-and-fall-roman-empire", "The History of the Decline and Fall of the Roman Empire", "Edward Gibbon", "1737 — 1794", "启蒙时代（18世纪）"),
    ("04历史地理", "秘鲁征服史"): ("conquest-of-peru", "History of the Conquest of Peru", "William H. Prescott", "1796 — 1859", "19世纪"),
    ("04历史地理", "印卡王室述评"): ("comentarios-reales-incas", "Comentarios reales de los Incas", "Inca Garcilaso de la Vega", "1539 — 1616", "近代早期（17世纪）"),
    ("04历史地理", "世界征服者史"): ("history-world-conqueror", "تاریخ جهانگشای (Tārīḫ-i Ǧahāngušāy)", "Ata-Malik Juvayni", "1226 — 1283", "中世纪"),
}

BOILERPLATE_PATTERNS = [
    "Project Gutenberg", "gutenberg.org", "Distributed Proofreaders",
    "START OF THE PROJECT GUTENBERG", "END OF THE PROJECT GUTENBERG",
    "START OF THIS PROJECT GUTENBERG", "END OF THIS PROJECT GUTENBERG",
    "Produced by ", "Release date:", "Most recently updated:",
    "Updated editions will replace the previous one",
    "Foundation's EIN", "501(c)(3)", "http://www.gutenberg",
    "https://www.gutenberg", "Wikisource", "Online Library of Liberty",
    "Liberty Fund", "TextGrid Repository",
]


def clean_html_text(s: str) -> str:
    s = re.sub(r"<br\s*/?>", " ", s, flags=re.I)
    s = re.sub(r"<small[^>]*>(.*?)</small>", r"[\1] ", s, flags=re.S | re.I)
    s = re.sub(r"<sup[^>]*>.*?</sup>", "", s, flags=re.S | re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = html_lib.unescape(s)
    s = re.sub(r"[\r\n\t\u00a0]+", " ", s)
    s = re.sub(r" {2,}", " ", s)
    return s.strip()


def is_boilerplate(txt: str) -> bool:
    if len(txt) < 3:
        return True
    for pat in BOILERPLATE_PATTERNS:
        if pat in txt:
            return True
    return False


def split_long_para(txt: str, max_len: int = 1600):
    if len(txt) <= max_len:
        return [txt]
    sents = re.split(r"(?<=[.?!;。？！；])\s+", txt)
    out, acc = [], ""
    for s in sents:
        if not s.strip():
            continue
        if acc and len(acc) + len(s) + 1 > max_len:
            out.append(acc.strip())
            acc = s
        else:
            acc = (acc + " " + s).strip() if acc else s
    if acc.strip():
        out.append(acc.strip())
    return out or [txt[:max_len]]


def consolidate_paragraphs(raw_paras, min_merge_len: int = 90, target_len: int = 750):
    """Merge tiny orphan lines into natural reading paragraphs while keeping reasonable lengths."""
    cleaned = []
    for p in raw_paras:
        p = re.sub(r"\s+", " ", p).strip()
        if not p or is_boilerplate(p):
            continue
        cleaned.append(p)

    merged = []
    for p in cleaned:
        if merged and len(p) < min_merge_len and len(merged[-1]) + len(p) < target_len:
            merged[-1] = merged[-1] + " " + p
        elif merged and len(merged[-1]) < min_merge_len and len(merged[-1]) + len(p) < target_len:
            merged[-1] = merged[-1] + " " + p
        else:
            merged.append(p)

    final = []
    for p in merged:
        final.extend(split_long_para(p, max_len=1600))
    return final


def extract_epub_chapters(epub_path: Path, vol_prefix: str = ""):
    """Extract ordered chapters & paragraphs from an EPUB file."""
    chapters = []
    with zipfile.ZipFile(epub_path) as z:
        namelist = z.namelist()
        opf = next((n for n in namelist if n.endswith(".opf")), None)
        spine = []
        if opf:
            try:
                root = ET.fromstring(z.read(opf))
                manifest = {}
                for item in root.iter():
                    if item.tag.endswith("}item") or item.tag == "item":
                        manifest[item.attrib.get("id")] = item.attrib.get("href")
                base = os.path.dirname(opf)
                for ref in root.iter():
                    if ref.tag.endswith("}itemref") or ref.tag == "itemref":
                        href = manifest.get(ref.attrib.get("idref"))
                        if href:
                            href_clean = href.split("#")[0]
                            full = os.path.normpath(os.path.join(base, href_clean)) if base else href_clean
                            full = full.replace("\\", "/")
                            if full in namelist:
                                spine.append(full)
            except Exception:
                spine = []
        if not spine:
            spine = [n for n in sorted(namelist) if n.endswith((".xhtml", ".html", ".htm"))]

        skip_file_tokens = ["nav.", "toc.", "cover", "titlepage", "colophon", "copyright", "wrap0000", "license", "about."]
        # First pass: parse each spine file into heading-split sections if huge
        raw_sections = []
        for sf in spine:
            low = os.path.basename(sf).lower()
            if any(tok in low for tok in skip_file_tokens):
                continue
            raw = z.read(sf).decode("utf-8", errors="ignore")
            body_m = re.search(r"<body[^>]*>(.*)</body>", raw, re.S | re.I)
            body = body_m.group(1) if body_m else raw
            # Remove script/style/footnote blocks
            body = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", body, flags=re.S | re.I)
            body = re.sub(r"<div[^>]*class=[\"'][^\"']*(pg-boilerplate|pg-header|pg-footer|footnote)[^\"']*[\"'][^>]*>.*?</div>", "", body, flags=re.S | re.I)
            body = re.sub(r"<section[^>]*class=[\"'][^\"']*(pg-boilerplate|pg-header|pg-footer)[^\"']*[\"'][^>]*>.*?</section>", "", body, flags=re.S | re.I)

            # Extract ordered sequence of headings (h1-h3) and paragraphs (p, blockquote, li)
            tokens = re.findall(r"<(h[1-3]|p|blockquote|div\s+class=[\"'][^\"']*para[^\"']*[\"'])[^>]*>(.*?)</(?:h[1-3]|p|blockquote|div)>", body, re.S | re.I)

            cur_title = ""
            cur_paras = []
            # If the file has many h2/h3 headings and lots of text, split into chapters on h1/h2
            h12_count = sum(1 for tag, _ in tokens if tag.lower() in ("h1", "h2"))
            split_on_h = h12_count >= 2 and len(tokens) > 80

            for tag, inner in tokens:
                tlow = tag.lower()
                txt = clean_html_text(inner)
                if not txt or is_boilerplate(txt):
                    continue
                if tlow in ("h1", "h2", "h3"):
                    if split_on_h and tlow in ("h1", "h2") and cur_paras:
                        raw_sections.append((cur_title, cur_paras))
                        cur_paras = []
                        cur_title = txt[:120]
                    elif not cur_title:
                        cur_title = txt[:120]
                    else:
                        # Minor subheading -> keep inline as bold-like separator paragraph if meaningful
                        if len(txt) <= 120:
                            cur_paras.append(txt)
                else:
                    cur_paras.append(txt)

            if cur_paras:
                raw_sections.append((cur_title, cur_paras))

        # Consolidate paragraphs and drop empty/tiny frontmatter sections
        for idx, (sec_title, raw_ps) in enumerate(raw_sections, 1):
            paras = consolidate_paragraphs(raw_ps)
            if not paras:
                continue
            # Skip tiny license/toc fragments (<120 chars total and <2 paras)
            if len(paras) == 1 and len(paras[0]) < 80 and any(k in paras[0].lower() for k in ["contents", "table of", "edition", "copyright", "index"]):
                continue
            title = sec_title or f"Section {idx}"
            if vol_prefix:
                title = f"{vol_prefix} · {title}"
            chapters.append({"title": title, "paragraphs": paras})

    # If too many tiny chapters (>160, e.g. 500 individual short sections/poems/aphorisms), group cleanly into ~40-60 chapters
    if len(chapters) > 120:
        grouped = []
        bucket_size = max(2, len(chapters) // 50)
        for i in range(0, len(chapters), bucket_size):
            chunk = chapters[i : i + bucket_size]
            first_t = chunk[0]["title"][:45]
            last_t = chunk[-1]["title"][:45]
            g_title = first_t if len(chunk) == 1 or first_t == last_t else f"{first_t} — {last_t}"
            g_paras = []
            for c in chunk:
                g_paras.extend(c["paragraphs"])
            grouped.append({"title": g_title, "paragraphs": g_paras})
        chapters = grouped

    # If still 1 giant chapter (>350 paras), split into readable parts (~120 paras each)
    final_chapters = []
    for ch in chapters:
        ps = ch["paragraphs"]
        if len(ps) <= 350:
            final_chapters.append(ch)
        else:
            step = 150
            parts = (len(ps) + step - 1) // step
            for k in range(parts):
                sub = ps[k * step : (k + 1) * step]
                final_chapters.append({
                    "title": f"{ch['title']}（{k + 1}/{parts}）",
                    "paragraphs": sub,
                })
    return final_chapters


def pdf_pages_to_paragraphs(pages_text):
    """Reconstruct readable paragraphs from extracted PDF page strings."""
    raw_paras = []
    buf = ""

    def flush():
        nonlocal buf
        t = re.sub(r"\s+", " ", buf).strip()
        if t and len(t) >= 8:
            raw_paras.append(t)
        buf = ""

    for pg in pages_text:
        lines = pg.splitlines()
        # Strip empty leading/trailing & standalone page numbers
        while lines and not lines[0].strip():
            lines.pop(0)
        while lines and not lines[-1].strip():
            lines.pop()
        if lines and re.match(r"^[\[\(\-—\s]*(\d+|[ivxlcdm]+)[\]\)\-—\s]*$", lines[-1].strip(), re.I):
            lines.pop()
        if lines and re.match(r"^[\[\(\-—\s]*(\d+|[ivxlcdm]+)[\]\)\-—\s]*$", lines[0].strip(), re.I):
            lines.pop(0)

        for ln in lines:
            st = ln.strip()
            if not st:
                flush()
                continue
            if not buf:
                buf = st
                continue
            # Hyphenated word wrap across line end
            if buf.endswith("-") and len(buf) >= 2 and buf[-2].isalpha() and st[0].isalpha():
                buf = buf[:-1] + st
            elif buf[-1] in ".?!;:\"”’»" and len(buf) > 220 and (st[0].isupper() or re.match(r"^(\d+\.|§|\(|[A-Z])", st)):
                flush()
                buf = st
            else:
                buf += " " + st
        # Flush on page boundary if ended cleanly and already reasonably long
        if buf and buf[-1] in ".?!:\"”’»" and len(buf) > 300:
            flush()
    flush()
    return consolidate_paragraphs(raw_paras, min_merge_len=100, target_len=800)


def extract_pdf_chapters(rel_key: str, pdf_cache: dict, vol_prefix: str = ""):
    info = pdf_cache.get(rel_key)
    if not info or info.get("is_scan"):
        return [], info.get("page_count", 0) if info else 0
    pages = info.get("pages", [])
    pc = len(pages)
    toc = info.get("toc", [])

    chapters = []
    # Use PDF TOC if reasonable (2 to 80 entries)
    clean_toc = sorted({t["page"]: t["title"].strip() for t in toc if t.get("title", "").strip()}.items())
    if 2 <= len(clean_toc) <= 80:
        for idx, (start_p, title) in enumerate(clean_toc):
            end_p = clean_toc[idx + 1][0] if idx + 1 < len(clean_toc) else pc
            if end_p <= start_p:
                continue
            paras = pdf_pages_to_paragraphs(pages[start_p:end_p])
            if not paras:
                continue
            t_label = f"{vol_prefix} · {title}" if vol_prefix else title
            chapters.append({"title": t_label[:120], "start_page": start_p + 1, "end_page": end_p, "paragraphs": paras})
    else:
        step = 35 if pc > 120 else 25
        for start_p in range(0, pc, step):
            end_p = min(pc, start_p + step)
            paras = pdf_pages_to_paragraphs(pages[start_p:end_p])
            if not paras:
                continue
            part_no = (start_p // step) + 1
            base_t = f"第 {part_no} 部分（p.{start_p + 1}–{end_p}）"
            t_label = f"{vol_prefix} · {base_t}" if vol_prefix else base_t
            chapters.append({"title": t_label, "start_page": start_p + 1, "end_page": end_p, "paragraphs": paras})

    return chapters, pc


def main():
    # 1. Preserve the 14 already-translated books cleanly
    if not TRANSLATED_SNAPSHOT.exists():
        shutil.copy2(CORPUS_OUT, TRANSLATED_SNAPSHOT)
        print(f"Snapshotted 14 translated books to {TRANSLATED_SNAPSHOT}")

    base_corpus = json.loads(TRANSLATED_SNAPSHOT.read_text(encoding="utf-8"))
    translated_books = base_corpus["books"]
    review_items = base_corpus.get("review_items", [])

    # Mark translated books explicitly
    translated_titles = set()
    for b in translated_books:
        b["has_translation"] = True
        translated_titles.add(b["title"].strip())

    pdf_cache = json.loads(PDF_EXTRACTED_PATH.read_text(encoding="utf-8")) if PDF_EXTRACTED_PATH.exists() else {}

    # 2. Read 书目.csv and ingest all untranslated books that have local files
    new_books = []
    stats = {"epub_books": 0, "pdf_text_books": 0, "pdf_scan_books": 0, "new_chapters": 0, "new_paras": 0, "new_chars": 0}

    with open(ORIG_ROOT / "书目.csv", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))

    cat_counters = {}
    for row in rows:
        cat_raw = row["分类"].strip()
        title = row["书名"].strip()
        files_str = row["本地文件"].strip()
        if not files_str:
            continue  # 待获取 without local files
        if title in translated_titles:
            continue  # Already in the 14 translated books!

        cat_counters[cat_raw] = cat_counters.get(cat_raw, 0) + 1
        palette = COVER_PALETTES.get(cat_raw, ["#284664"])
        cover_color = palette[(cat_counters[cat_raw] - 1) % len(palette)]

        extra = BOOK_EXTRAS.get((cat_raw, title))
        if extra:
            slug, orig_title, author_orig, author_dates, era = extra
        else:
            slug = f"book-{cat_raw[:2]}-{row['编号'].strip()}"
            orig_title = title
            author_orig = row["作者或来源"].strip()
            author_dates = "公有领域"
            era = "历史典籍"

        author = row["作者或来源"].strip()
        lang = row["语言"].strip()
        note = row["版本说明"].strip()
        source_url = row["出处或线索"].strip().split("|")[0].strip()
        local_files = [x.strip() for x in files_str.split("|") if x.strip()]

        book_chapters = []
        total_pages = 0
        had_epub = False
        had_pdf_text = False
        had_scan_only = False

        for f_idx, fn in enumerate(local_files):
            fp = ORIG_ROOT / cat_raw / fn
            if not fp.exists():
                continue
            vol_prefix = ""
            if len(local_files) > 1:
                m_vol = re.search(r"·\s*([^.]+)", fn)
                vol_prefix = m_vol.group(1).strip() if m_vol else f"卷{f_idx + 1}"

            if fn.lower().endswith(".epub"):
                had_epub = True
                chs = extract_epub_chapters(fp, vol_prefix=vol_prefix)
                book_chapters.extend(chs)
            elif fn.lower().endswith(".pdf"):
                rel_key = f"{cat_raw}/{fn}"
                chs, pc = extract_pdf_chapters(rel_key, pdf_cache, vol_prefix=vol_prefix)
                total_pages += pc
                if chs:
                    had_pdf_text = True
                    book_chapters.extend(chs)
                else:
                    had_scan_only = True

        # Handle scan-only PDFs gracefully
        is_scan_book = (not book_chapters) and had_scan_only
        if is_scan_book:
            stats["pdf_scan_books"] += 1
            book_chapters = [{
                "title": "底本说明（影印扫描版待录入）",
                "start_page": 1,
                "end_page": total_pages,
                "paragraphs": [
                    f"本书《{title}》（{orig_title}，{author} 著，{lang}）已从原著书库收录入馆，当前本地底本为历史影印扫描版 PDF（共 {total_pages} 页，暂未包含可选中文本层）。"
                    + (f" 版本说明：{note}" if note else "")
                    + (f" 公开影印底本出处：{source_url}" if source_url else "")
                    + " 待完成高精度 OCR 校录或替换为结构化文本底本后，将开放逐段原文阅读与社区协作翻译。"
                ],
            }]
        elif had_epub:
            stats["epub_books"] += 1
        elif had_pdf_text:
            stats["pdf_text_books"] += 1

        formatted_chapters = []
        book_para_cnt = 0
        book_char_cnt = 0
        for ci, ch in enumerate(book_chapters, 1):
            paras_out = []
            for pi, ptxt in enumerate(ch["paragraphs"], 1):
                book_para_cnt += 1
                book_char_cnt += len(ptxt)
                paras_out.append({
                    "para_index": pi,
                    "anchor": None,
                    "original_text": ptxt,
                    "ai_draft": "",
                    "current_translation": "",
                    "footnotes": [],
                })
            formatted_chapters.append({
                "chapter_index": ci,
                "title": ch["title"],
                "start_page": ch.get("start_page", 0),
                "end_page": ch.get("end_page", 0),
                "paragraphs": paras_out,
            })

        stats["new_chapters"] += len(formatted_chapters)
        stats["new_paras"] += book_para_cnt
        stats["new_chars"] += book_char_cnt

        edition_desc = note if note else f"公有领域{lang}原著数字化底本（收录自原著书库 / {cat_raw}）"
        summary_desc = (
            f"{author}（{author_orig}）经典{CATEGORY_MAP.get(cat_raw, cat_raw)}原著，当前已收录{lang}原著全文（共 {len(formatted_chapters)} 章 · {book_para_cnt} 段），暂未进行 AI 翻译，开放原文阅读与社区人工首译。"
            if not is_scan_book
            else f"{author}（{author_orig}）经典{CATEGORY_MAP.get(cat_raw, cat_raw)}原著，本地底本为影印扫描版 PDF（{total_pages} 页），待 OCR 录入文本后开放逐段翻译。"
        )

        new_books.append({
            "slug": slug,
            "pdf": "",
            "epub": " | ".join(local_files),
            "title": title,
            "original_title": orig_title,
            "author": author,
            "author_original": author_orig,
            "author_dates": author_dates,
            "era": era,
            "category": CATEGORY_MAP.get(cat_raw, cat_raw),
            "language": lang,
            "status": "筹备中",
            "has_translation": False,
            "is_scan_only": is_scan_book,
            "copyright_status": f"公有领域原著底本（{row['状态'].strip()}；来源：{source_url or '原著书库'}）",
            "source_edition": edition_desc,
            "source_url": source_url,
            "style_guide": "本书目前仅收录原著原文，暂未进行 AI 初译。欢迎社区译者对照原文发起首版中文翻译与核心术语讨论。",
            "summary": summary_desc,
            "cover_color": cover_color,
            "page_count": total_pages,
            "chapters": formatted_chapters,
            "glossary": [],
        })

    all_books = translated_books + new_books

    # 3. Write unified corpus.json
    full_corpus = {
        "generated_at": "2026-12-31",
        "total_books": len(all_books),
        "translated_books": len(translated_books),
        "original_only_books": len(new_books),
        "books": all_books,
        "review_items": review_items,
    }
    CORPUS_OUT.write_text(json.dumps(full_corpus, ensure_ascii=False), encoding="utf-8")

    # 4. Write per-book sharded JSONs into public/corpus/
    if PUBLIC_CORPUS_DIR.exists():
        shutil.rmtree(PUBLIC_CORPUS_DIR)
    PUBLIC_CORPUS_DIR.mkdir(parents=True, exist_ok=True)

    manifest = []
    max_shard_mb = 0.0
    max_shard_name = ""
    total_shard_bytes = 0

    for b in all_books:
        shard = {
            "slug": b["slug"],
            "title": b["title"],
            "has_translation": bool(b.get("has_translation", False)),
            "chapters": b["chapters"],
            "glossary": b.get("glossary", []),
        }
        shard_path = PUBLIC_CORPUS_DIR / f"{b['slug']}.json"
        raw_bytes = json.dumps(shard, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        shard_path.write_bytes(raw_bytes)
        sz_mb = len(raw_bytes) / (1024 * 1024)
        total_shard_bytes += len(raw_bytes)
        if sz_mb > max_shard_mb:
            max_shard_mb = sz_mb
            max_shard_name = b["slug"]

        manifest.append({
            "slug": b["slug"],
            "title": b["title"],
            "category": b["category"],
            "language": b["language"],
            "status": b["status"],
            "has_translation": bool(b.get("has_translation", False)),
            "is_scan_only": bool(b.get("is_scan_only", False)),
            "chapter_count": len(b["chapters"]),
            "paragraph_count": sum(len(c["paragraphs"]) for c in b["chapters"]),
            "glossary_count": len(b.get("glossary", [])),
            "size_kb": round(len(raw_bytes) / 1024, 1),
        })

    (PUBLIC_CORPUS_DIR / "manifest.json").write_text(
        json.dumps({"books": manifest}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print("=== FULL LIBRARY BUILD COMPLETE ===")
    print(f"Total books: {len(all_books)} (14 translated + {len(new_books)} untranslated from 原著书库)")
    print(f"Untranslated breakdown: EPUB={stats['epub_books']}, PDF-text={stats['pdf_text_books']}, PDF-scan={stats['pdf_scan_books']}")
    print(f"New chapters: {stats['new_chapters']}, New paragraphs: {stats['new_paras']:,}, New chars: {stats['new_chars']:,}")
    print(f"Shards total size: {total_shard_bytes / (1024*1024):.2f} MB (largest shard: {max_shard_name} = {max_shard_mb:.2f} MB)")
    print(f"corpus.json size: {CORPUS_OUT.stat().st_size / (1024*1024):.2f} MB")


if __name__ == "__main__":
    main()
