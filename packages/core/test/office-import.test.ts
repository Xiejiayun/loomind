import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  importFromDocx,
  importFromPptx,
  importFromXlsx,
  MAX_XLSX_DIRECT_ROWS,
  MindmapDocumentSchema,
  parseDocxSource,
  parsePptxSource,
  parseXlsxSource,
  resolveOfficeRelTarget,
  richTextToPlainText,
  validateDocumentInvariants,
} from "../src/index.js";

function makeZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) {
    input[k] = typeof v === "string" ? strToU8(v) : v;
  }
  return zipSync(input);
}

describe("Office OOXML parsers (.docx / .pptx / .xlsx)", () => {
  it("resolves internal relative OOXML relationship targets safely and rejects traversal/external schemes", () => {
    expect(resolveOfficeRelTarget("ppt/slides/slide1.xml", "../notesSlides/notesSlide7.xml")).toBe(
      "ppt/notesSlides/notesSlide7.xml",
    );
    expect(resolveOfficeRelTarget("xl/workbook.xml", "worksheets/sheet2.xml")).toBe("xl/worksheets/sheet2.xml");
    expect(resolveOfficeRelTarget("ppt/slides/slide1.xml", "/ppt/notesSlides/notesSlide2.xml")).toBe(
      "ppt/notesSlides/notesSlide2.xml",
    );
    expect(resolveOfficeRelTarget("ppt/slides/slide1.xml", "../../../../etc/passwd")).toBeNull();
    expect(resolveOfficeRelTarget("ppt/slides/slide1.xml", "https://evil.example/notes.xml")).toBeNull();
    expect(resolveOfficeRelTarget("word/document.xml", "file:///c:/windows/win.ini")).toBeNull();
  });

  it("parses DOCX headings (EN & ZH), paragraphs, and tables into a valid MindmapDocument + ordered passages", () => {
    const docx = makeZip({
      "docProps/core.xml": `<cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>产品评审纪要</dc:title></cp:coreProperties>`,
      "word/styles.xml": `
        <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:style w:type="paragraph" w:styleId="TitleH1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
          <w:style w:type="paragraph" w:styleId="SubH2"><w:name w:val="标题 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
        </w:styles>`,
      "word/document.xml": `
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:pPr><w:pStyle w:val="TitleH1"/></w:pPr><w:r><w:t>成本评估</w:t></w:r></w:p>
            <w:p><w:r><w:t>首图保存失败主要发生在空白页退出。</w:t></w:r></w:p>
            <w:p><w:pPr><w:pStyle w:val="SubH2"/></w:pPr><w:r><w:t>对比表格</w:t></w:r></w:p>
            <w:tbl>
              <w:tr><w:tc><w:p><w:r><w:t>方案</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>成本</w:t></w:r></w:p></w:tc></w:tr>
              <w:tr><w:tc><w:p><w:r><w:t>浏览器解析</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>$0/月</w:t></w:r></w:p></w:tc></w:tr>
            </w:tbl>
          </w:body>
        </w:document>`,
    });

    const parsed = parseDocxSource(docx, { fileName: "review.docx" });
    expect(parsed.format).toBe("docx");
    expect(parsed.title).toBe("产品评审纪要");
    expect(parsed.warnings).toEqual([]);
    expect(MindmapDocumentSchema.safeParse(parsed.document).success).toBe(true);
    expect(validateDocumentInvariants(parsed.document)).toEqual([]);

    const root = parsed.document.sheets[0].rootTopic;
    expect(richTextToPlainText(root.title)).toBe("产品评审纪要");
    expect(richTextToPlainText(root.children[0].title)).toBe("成本评估");
    expect(root.children[0].note?.text).toContain("首图保存失败");
    expect(richTextToPlainText(root.children[0].children[0].title)).toBe("对比表格");
    expect(root.children[0].children[0].note?.text).toContain("浏览器解析");

    expect(parsed.passages.some((p) => p.sourceKind === "text" && p.locator.includes("成本评估") && p.quote.includes("首图保存失败"))).toBe(true);
    expect(parsed.passages.some((p) => p.locator.includes("Table 1 Row 1") && p.quote.includes("方案: 浏览器解析 | 成本: $0/月"))).toBe(true);
    expect(importFromDocx(docx).sheets[0].rootTopic.children).toHaveLength(1);
  });

  it("parses PPTX using presentation.xml slide order and per-slide .rels notesSlides mapping (non-matching numbering)", () => {
    const pptx = makeZip({
      "ppt/presentation.xml": `
        <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldIdLst>
            <p:sldId id="256" r:id="rIdSecond"/>
            <p:sldId id="257" r:id="rIdFirst"/>
          </p:sldIdLst>
        </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rIdFirst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
          <Relationship Id="rIdSecond" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
        </Relationships>`,
      "ppt/slides/slide2.xml": `
        <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Opening Slide (Part 2)</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:sld>`,
      "ppt/slides/_rels/slide2.xml.rels": `
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rIdNote" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide9.xml"/>
        </Relationships>`,
      "ppt/notesSlides/notesSlide9.xml": `
        <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Speaker note mapped from notesSlide9</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:notes>`,
      "ppt/slides/slide1.xml": `
        <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Second Slide (Part 1)</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Key takeaway bullet</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:sld>`,
    });

    const parsed = parsePptxSource(pptx, { fileName: "deck.pptx" });
    expect(parsed.unitCount).toBe(2);
    expect(MindmapDocumentSchema.safeParse(parsed.document).success).toBe(true);
    const root = parsed.document.sheets[0].rootTopic;
    // Slide 1 in deck order MUST be slide2.xml ("Opening Slide (Part 2)"), paired with notesSlide9!
    expect(richTextToPlainText(root.children[0].title)).toBe("Opening Slide (Part 2)");
    expect(root.children[0].note?.text).toBe("Speaker note mapped from notesSlide9");
    expect(richTextToPlainText(root.children[1].title)).toBe("Second Slide (Part 1)");
    expect(richTextToPlainText(root.children[1].children[0].title)).toBe("Key takeaway bullet");
    expect(parsed.passages.some((p) => p.locator === "Slide 1 (Notes) / Para 1" && p.quote.includes("notesSlide9"))).toBe(true);
    expect(importFromPptx(pptx, { structure: "timeline" }).sheets[0].structure).toBe("timeline");
  });

  it("parses XLSX shared/inline strings, percents, 1900 dates, missing formula caches, and >150 row diagnostics", () => {
    const extraRows: string[] = [];
    for (let r = 3; r <= MAX_XLSX_DIRECT_ROWS + 5; r += 1) {
      extraRows.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>Item ${r}</t></is></c><c r="B${r}"><v>${r}</v></c></row>`);
    }

    const xlsx = makeZip({
      "xl/workbook.xml": `
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <workbookPr date1904="0"/>
          <sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets>
        </workbook>`,
      "xl/_rels/workbook.xml.rels": `
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        </Relationships>`,
      "xl/sharedStrings.xml": `
        <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <si><t>区域</t></si>
          <si><t>增长率</t></si>
          <si><t>日期</t></si>
          <si><t>预算公式</t></si>
          <si><t>华东</t></si>
        </sst>`,
      "xl/styles.xml": `
        <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <cellXfs count="3">
            <xf numFmtId="0"/>
            <xf numFmtId="10"/>
            <xf numFmtId="14"/>
          </cellXfs>
        </styleSheet>`,
      "xl/worksheets/sheet1.xml": `
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1">
              <c r="A1" t="s"><v>0</v></c>
              <c r="B1" t="s"><v>1</v></c>
              <c r="C1" t="s"><v>2</v></c>
              <c r="D1" t="s"><v>3</v></c>
            </row>
            <row r="2">
              <c r="A2" t="s"><v>4</v></c>
              <c r="B2" s="1"><v>0.256</v></c>
              <c r="C2" s="2"><v>46002</v></c>
              <c r="D2"><f>SUM(B2:B10)</f></c>
            </row>
            ${extraRows.join("")}
          </sheetData>
        </worksheet>`,
    });

    const parsed = parseXlsxSource(xlsx, { fileName: "sales.xlsx" });
    expect(MindmapDocumentSchema.safeParse(parsed.document).success).toBe(true);
    expect(validateDocumentInvariants(parsed.document)).toEqual([]);
    expect(parsed.document.sheets[0].structure).toBe("treeTable");
    // Direct map caps at MAX_XLSX_DIRECT_ROWS data rows and emits a clear diagnostic warning
    expect(parsed.document.sheets[0].rootTopic.children).toHaveLength(MAX_XLSX_DIRECT_ROWS);
    expect(parsed.warnings.some((w) => w.includes("formula cell(s) without cached values"))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes(`rows 1–${MAX_XLSX_DIRECT_ROWS}`))).toBe(true);

    const firstRow = parsed.document.sheets[0].rootTopic.children[0];
    expect(richTextToPlainText(firstRow.title)).toBe("华东");
    expect(firstRow.properties).toEqual([
      { key: "增长率", value: "25.6%", kind: "number" },
      { key: "日期", value: "2025-12-11", kind: "date" },
    ]);
    expect(parsed.passages[0].locator).toBe("销售!A2:C2");
    expect(parsed.passages[0].quote).toContain("增长率: 25.6%");
    expect(parsed.passages[0].quote).toContain("日期: 2025-12-11");
    expect(importFromXlsx(xlsx, { structure: "matrix" }).sheets[0].structure).toBe("matrix");
  });

  it("rejects XXE/DTD XML declarations, zip path traversal, and OLE2 legacy/encrypted binaries", () => {
    const xxeDocx = makeZip({
      "word/document.xml": `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`,
    });
    expect(() => parseDocxSource(xxeDocx)).toThrow(/Unsafe XML declaration/i);

    const traversalZip = makeZip({
      "../evil.xml": "<x/>",
      "word/document.xml": "<w:document/>",
    });
    expect(() => parseDocxSource(traversalZip)).toThrow(/unsafe entry path/i);

    const ole2Header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(() => parseDocxSource(ole2Header)).toThrow(/Encrypted Office file or legacy binary/i);
  });

  it("preserves nested DOCX tables inside their enclosing cell instead of flattening rows", () => {
    const nestedDocx = makeZip({
      "word/document.xml": `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Vendor Matrix</w:t></w:r></w:p>
            <w:tbl>
              <w:tr><w:tc><w:p><w:r><w:t>Vendor</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Details</w:t></w:r></w:p></w:tc></w:tr>
              <w:tr>
                <w:tc><w:p><w:r><w:t>Cloudflare</w:t></w:r></w:p></w:tc>
                <w:tc>
                  <w:p><w:r><w:t>Edge runtime</w:t></w:r></w:p>
                  <w:tbl>
                    <w:tr><w:tc><w:p><w:r><w:t>SLA</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>99.99%</w:t></w:r></w:p></w:tc></w:tr>
                  </w:tbl>
                </w:tc>
              </w:tr>
            </w:tbl>
          </w:body>
        </w:document>`,
    });

    const parsed = parseDocxSource(nestedDocx);
    const tablePassages = parsed.passages.filter((p) => p.locator.includes("Table 1"));
    expect(tablePassages).toHaveLength(1);
    expect(tablePassages[0].quote).toContain("Vendor: Cloudflare");
    expect(tablePassages[0].quote).toContain("Edge runtime");
    expect(tablePassages[0].quote).toContain("[SLA · 99.99%]");
  });

  it("supports XLSX selectedSheets filtering, sheetNames reporting, and custom headerRow selection", () => {
    const multiSheetXlsx = makeZip({
      "xl/workbook.xml": `<?xml version="1.0"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets>
            <sheet name="Summary" sheetId="1" r:id="rId1"/>
            <sheet name="Metrics" sheetId="2" r:id="rId2"/>
          </sheets>
        </workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
        </Relationships>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>Overview Row</t></is></c></row>
        </sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<?xml version="1.0"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Quarterly Banner</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>Metric</t></is></c><c r="B2" t="inlineStr"><is><t>Target</t></is></c></row>
          <row r="3"><c r="A3" t="inlineStr"><is><t>Latency</t></is></c><c r="B3" t="inlineStr"><is><t>50ms</t></is></c></row>
        </sheetData></worksheet>`,
    });

    const filtered = parseXlsxSource(multiSheetXlsx, {
      selectedSheets: ["Metrics"],
      headerRow: 2,
      structure: "matrix",
    });
    expect(filtered.sheetNames).toEqual(["Summary", "Metrics"]);
    expect(filtered.unitCount).toBe(1);
    expect(filtered.document.sheets).toHaveLength(1);
    expect(filtered.document.sheets[0].title).toBe("Metrics");
    expect(filtered.document.sheets[0].structure).toBe("matrix");
    expect(filtered.document.sheets[0].rootTopic.children).toHaveLength(1);
    expect(filtered.document.sheets[0].rootTopic.children[0].properties).toEqual([
      { key: "Target", value: "50ms", kind: "text" },
    ]);
  });
});
