import Foundation
import PDFKit

struct PageData: Codable {
    let page: Int
    let text: String
}

struct OutlineItem: Codable {
    let title: String
    let page: Int
    let level: Int
}

struct BookRawPDF: Codable {
    let filename: String
    let pageCount: Int
    let outline: [OutlineItem]
    let pages: [PageData]
}

func collectOutline(_ node: PDFOutline, doc: PDFDocument, level: Int, into result: inout [OutlineItem]) {
    if let label = node.label, !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        var pageNum = 0
        if let dest = node.destination, let page = dest.page {
            pageNum = doc.index(for: page) + 1
        }
        result.append(OutlineItem(title: label.trimmingCharacters(in: .whitespacesAndNewlines), page: pageNum, level: level))
    }
    for i in 0..<node.numberOfChildren {
        if let child = node.child(at: i) {
            collectOutline(child, doc: doc, level: level + 1, into: &result)
        }
    }
}

let dir = "/Users/yang/my projects/translation"
let outPath = "/Users/yang/my projects/translation/platform/data/raw_pdfs.json"
let fm = FileManager.default
let files = try fm.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix(".pdf") }.sorted()

var books: [BookRawPDF] = []
for f in files {
    let path = dir + "/" + f
    guard let doc = PDFDocument(url: URL(fileURLWithPath: path)) else {
        fputs("Failed to open \(f)\n", stderr)
        continue
    }
    var outlineItems: [OutlineItem] = []
    if let root = doc.outlineRoot {
        collectOutline(root, doc: doc, level: 0, into: &outlineItems)
    }
    var pages: [PageData] = []
    for i in 0..<doc.pageCount {
        let txt = doc.page(at: i)?.string ?? ""
        pages.append(PageData(page: i + 1, text: txt))
    }
    books.append(BookRawPDF(filename: f, pageCount: doc.pageCount, outline: outlineItems, pages: pages))
    print("Extracted \(f): \(doc.pageCount) pages, \(outlineItems.count) outline items")
}

let encoder = JSONEncoder()
let data = try encoder.encode(books)
try data.write(to: URL(fileURLWithPath: outPath))
print("Wrote \(outPath) (\(data.count) bytes)")
