import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { appendGstr1Worksheets, GSTR1_ALL_HISTORY_PARAMS, type Gstr1Report } from "../gstr1Export";

describe("GSTR-1 Excel export", () => {
  it("uses an explicit all-history request with legacy-compatible date bounds", () => {
    expect(GSTR1_ALL_HISTORY_PARAMS).toEqual({scope:"all",startDate:"0001-01-01",endDate:"9999-12-31"});
  });
  it("keeps both report sheets identical with exact columns, numeric amounts and unique revenue", () => {
    const workbook = XLSX.utils.book_new();
    const row = { orderId:"private-order-id", buyerGstin:"", partyName:"Buyer", transactionType:"Sale", invoiceNo:"UV/OF/2627/00001",
      invoiceDate:"10/12/2026", invoiceValue:217, rate:5, cessRate:0, taxableValue:100,
      reverseCharge:"N", igst:0, cgst:2.5, sgst:2.5, cess:0, placeOfSupply:"WEST BENGAL" };
    const report: Gstr1Report = {
      seller: {name:"UNIVILLAGE AGRO PRIVATE LIMITED",gstin:"19AADCU4865F1Z1"},
      rows: [row, {...row, transactionType:"Other", rate:12, cgst:6, sgst:6}],
      summary: {invoiceCount:1,invoiceValue:217,taxableValue:200,igst:0,cgst:8.5,sgst:8.5,cess:0,reviewCount:1,excludedCount:1},
      issues: [{orderId:"bad",invoiceNo:"X",invoiceDate:"",invoiceValue:null,reason:"Missing date",excluded:true}],
    };
    appendGstr1Worksheets(XLSX, workbook, report, "01/12/2026 - 31/12/2026");
    const restored = XLSX.read(XLSX.write(workbook, {bookType:"xlsx", type:"array"}), {type:"array"});
    expect(restored.SheetNames).toEqual(["Sales Report","GSTR1 Report","GST Review"]);
    const gst = restored.Sheets["GSTR1 Report"];
    const data = XLSX.utils.sheet_to_json<unknown[]>(gst, {header:1});
    expect(XLSX.utils.sheet_to_json(restored.Sheets["Sales Report"], {header:1})).toEqual(data);
    expect(JSON.stringify(data)).not.toContain("private-order-id");
    expect(gst.A1.v).toBe("GSTR1 Report");
    expect(gst.B2.v).toBe("Period");
    expect(gst.C2.v).toBe("01/12/2026 - 31/12/2026");
    expect(gst.B3.v).toBe("1. GSTIN");
    expect(gst.C3.v).toBe(report.seller.gstin);
    expect(gst.B4.v).toBe("2.a Legal name of the registered person.");
    expect(gst.C4.v).toBe(report.seller.name);
    expect(gst.B5.v).toBe("2.b Trade name, if any");
    expect(gst.B6.v).toBe("3.a Aggregate turnover of the preceeding Financial Year");
    expect(gst.B7.v).toBe("3.b Aggregate turnover, April to June 2017");
    expect(data[7].slice(1)).toEqual(["GSTIN/UIN", "Party Name", "Transaction Type", "Invoice No.",
      "Invoice Date", "Invoice Value", "Rate", "Cess Rate", "Taxable value", "Reverse Charge",
      "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount",
      "Place of Supply(Name of state)"]);
    expect(gst.G9.v).toBe(217);
    expect(gst.G10.v).toBe(217);
    expect(gst.H10.v).toBe(12);
    expect(gst.D9.v).toBe("Sale");
    expect(gst.D10.v).toBe("Sale");
    expect(restored.Sheets["GST Review"].B4.v).toBe(217);
    expect(restored.Sheets["GST Review"].E14.v).toBe("Excluded - review required");
  });
});
