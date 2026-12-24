import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Gstr1SalesTable from "../../components/admin/Gstr1SalesTable";
import { GSTR1_HEADERS, type Gstr1Report } from "../gstr1Export";

const report: Gstr1Report = {
  seller: {name:"UNIVILLAGE AGRO PRIVATE LIMITED", gstin:"19AADCU4865F1Z1"},
  rows: [
    {orderId:"offline-1",buyerGstin:"",partyName:"Distributor",transactionType:"Other",invoiceNo:"UV/OF/2627/00001",
     invoiceDate:"24/12/2026",invoiceValue:217,rate:5,cessRate:0,taxableValue:100,reverseCharge:"N",igst:0,cgst:2.5,sgst:2.5,cess:0,placeOfSupply:"West Bengal"},
    {orderId:"offline-1",buyerGstin:"",partyName:"Distributor",transactionType:"Sale",invoiceNo:"UV/OF/2627/00001",
     invoiceDate:"24/12/2026",invoiceValue:217,rate:12,cessRate:0,taxableValue:100,reverseCharge:"N",igst:0,cgst:6,sgst:6,cess:0,placeOfSupply:"West Bengal"},
  ],
  summary:{invoiceCount:1,invoiceValue:217,taxableValue:200,igst:0,cgst:8.5,sgst:8.5,cess:0,reviewCount:0,excludedCount:0},
  issues:[],
};

describe("Sales Reports GSTR-1 table", () => {
  it("renders the same headings, all 15 columns, rows and deduplicated totals as the export", () => {
    const html = renderToStaticMarkup(createElement(Gstr1SalesTable, {report,onDownloadInvoice:()=>{}}));
    expect(html).not.toContain(">Period<");
    const headers = [...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(m=>m[1]);
    expect(headers).toEqual(GSTR1_HEADERS);
    expect(html).toContain("UNIVILLAGE AGRO PRIVATE LIMITED");
    expect(html).toContain("19AADCU4865F1Z1");
    expect(html).toContain("1 issued invoice");
    expect(html).toContain("2 GST-rate rows");
    expect(html.match(/>Sale<\/td>/g)).toHaveLength(2);
    expect(html).toContain("Total invoice value (counted once)");
    expect(html).toContain("₹217.00");
    expect(html).toContain('aria-label="Download invoice UV/OF/2627/00001"');
    expect(html).not.toContain(">Other<");
  });
  it("renders an empty state without a fabricated invoice row", () => {
    const empty = {...report, rows:[], summary:{...report.summary, invoiceCount:0, invoiceValue:0}};
    const html = renderToStaticMarkup(createElement(Gstr1SalesTable, {report:empty,onDownloadInvoice:()=>{}}));
    expect(html).toContain("No reportable issued invoices found.");
    expect(html).toContain('colSpan="15"');
  });
});
