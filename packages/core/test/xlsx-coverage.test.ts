import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseXlsxSource, richTextToPlainText } from "../src/index.js";

function workbook(rows: string[]) {
  return zipSync({
    "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="Plan" sheetId="1" r:id="sheet"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="sheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`),
  });
}

function row(number: number, cells: string[]) {
  const xml = cells.map((text, index) => {
    const ref = String.fromCharCode(65 + index) + number;
    return text ? `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>` : `<c r="${ref}"/>`;
  });
  return `<row r="${number}">${xml.join("")}</row>`;
}

describe("XLSX direct map and source coverage", () => {
  it.each([149, 150, 151])("limits direct structure but retains every candidate across %i data rows", (count) => {
    const data = Array.from({ length: count }, (_, index) => row(index + 5, [`Task ${index}`]));
    const result = parseXlsxSource(workbook([row(4, ["Name"]), ...data]));
    expect(result.document.sheets[0].rootTopic.children).toHaveLength(Math.min(count, 150));
    expect(result.passages).toHaveLength(count);
    expect(result.passages.at(-1)?.locator).toBe(`Plan!A${count + 4}`);
    if (count > 150) expect(result.warnings.join(" ")).toMatch(/rows 1–150.*5–154/);
    else expect(result.warnings).toEqual([]);
  });

  it.each([9, 10])("counts nonempty columns and identifies fields omitted at %i columns", (count) => {
    const values = Array.from({ length: count }, (_, index) => `Value${index}`);
    const result = parseXlsxSource(workbook([row(1, values.map((value) => `Key${value}`)), row(2, values)]));
    const topic = result.document.sheets[0].rootTopic.children[0];
    expect(richTextToPlainText(topic.title)).toBe("Value0");
    expect(topic.properties).toHaveLength(8);
    expect(topic.properties?.at(-1)?.value).toBe("Value8");
    expect(result.passages[0].quote).toContain(values.at(-1));
    if (count === 10) expect(result.warnings.join(" ")).toMatch(/1 .*cell.*J2.*8 properties/);
    else expect(result.warnings).toEqual([]);
  });

  it("treats an explicit empty, last, or out-of-range header as zero data, without reimporting preambles", () => {
    const bytes = workbook([row(1, ["Preamble"]), '<row r="2"/>', row(3, ["Header"])]);
    for (const headerRow of [0, 2, 3, 4]) {
      const result = parseXlsxSource(bytes, { headerRow });
      expect(result.document.sheets[0].rootTopic.children).toEqual([]);
      expect(result.passages).toEqual([]);
      expect(result.warnings.join(" ")).toContain(`header row ${headerRow}`);
    }
    const only = workbook([row(4, ["Single value", "Detail"])]);
    expect(parseXlsxSource(only).document.sheets[0].rootTopic.children[0].properties?.[0].key).toBe("B");
    expect(parseXlsxSource(only, { headerRow: 4 }).passages).toEqual([]);
    expect(parseXlsxSource(workbook([])).warnings.join(" ")).toContain("empty");
  });

  it("does not import all worksheets for an invalid selection", () => {
    const bytes = workbook([row(1, ["Task"]), row(2, ["Not selected"])]);
    for (const selectedSheets of [[], ["Missing"]]) {
      const result = parseXlsxSource(bytes, { selectedSheets });
      expect(result.passages).toEqual([]);
      expect(result.warnings.join(" ")).toContain("selection");
      expect(result.document.sheets[0].rootTopic.children).toHaveLength(0);
    }
  });

  it("keeps sparse references and uncropped fields in candidate passages", () => {
    const heading = "K".repeat(39) + "😀";
    const longTitle = "T".repeat(159) + "😀";
    const value = "V".repeat(119) + "😀tail";
    const result = parseXlsxSource(workbook([row(3, ["", "Name", "", heading]), row(7, ["", longTitle, "", value])]));
    const task = result.document.sheets[0].rootTopic.children[0];
    expect(richTextToPlainText(task.title)).toBe("T".repeat(159));
    expect(task.properties).toEqual([{ key: "K".repeat(39), value: "V".repeat(119), kind: "text" }]);
    expect(result.passages[0]).toMatchObject({ locator: "Plan!B7:D7", quote: `Name: ${longTitle} | ${heading}: ${value}` });
    expect(result.warnings.join(" ")).toMatch(/3 .*truncated/);
  });
});
