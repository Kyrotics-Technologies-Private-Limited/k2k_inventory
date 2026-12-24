import { GSTR1_FIELDS, GSTR1_HEADERS, GSTR1_MONEY_COLUMNS, getGstr1HeadingRows, getGstr1RowValues, type Gstr1Report } from "../../utils/gstr1Export";

interface Props {
  report: Gstr1Report;
  downloadingOrderId?: string | null;
  onDownloadInvoice: (orderId: string, invoiceNo: string) => void;
}

export default function Gstr1SalesTable({ report, downloadingOrderId, onDownloadInvoice }: Props) {
  const reviewed = new Set(report.issues.filter(issue => !issue.excluded).map(issue => issue.invoiceNo));
  return (
    <section className="rounded-lg border border-gray-200 bg-white shadow-sm overflow-hidden" aria-label="GSTR1 Report">
      <div className="px-5 py-4 border-b border-gray-200">
        <h2 className="text-lg font-semibold text-gray-900">GSTR1 Report</h2>
        <dl className="mt-3 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {getGstr1HeadingRows(report).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-gray-600">{label}</dt>
              <dd className="font-medium text-gray-900 break-words">{value || <span aria-label="Not provided">—</span>}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="px-5 py-3 flex flex-wrap justify-between gap-2 text-sm border-b border-gray-200">
        <span className="text-gray-600">{report.summary.invoiceCount} issued invoice{report.summary.invoiceCount === 1 ? "" : "s"} · {report.rows.length} GST-rate row{report.rows.length === 1 ? "" : "s"}</span>
        <span className="font-medium text-gray-900">Total invoice value (counted once): ₹{report.summary.invoiceValue.toLocaleString("en-IN", {minimumFractionDigits:2, maximumFractionDigits:2})}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200 text-sm" aria-label="GSTR-1 sales invoices">
          <thead className="bg-green-50">
            <tr>
              {GSTR1_HEADERS.map((header, i) => (
                <th key={header} scope="col" className={`px-3 py-3 whitespace-nowrap font-semibold text-gray-700 ${GSTR1_MONEY_COLUMNS.includes(i) ? "text-right" : "text-left"}`}>{header}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {report.rows.map(row => (
              <tr key={`${row.orderId ?? row.invoiceNo}-${row.rate}-${row.cessRate}`} className={reviewed.has(String(row.invoiceNo)) ? "bg-amber-50 hover:bg-amber-100/60" : "hover:bg-gray-50"}>
                {getGstr1RowValues(row).map((value, i) => {
                  const field = GSTR1_FIELDS[i];
                  const isMoney = GSTR1_MONEY_COLUMNS.includes(i);
                  return (
                    <td key={field} className={`px-3 py-3 whitespace-nowrap text-gray-700 ${isMoney ? "text-right tabular-nums" : ""}`}>
                      {field === "invoiceNo" && row.orderId ? (
                        <button type="button" className="text-green-700 font-medium underline decoration-green-300 underline-offset-2 hover:text-green-900 disabled:opacity-50 cursor-pointer"
                          disabled={Boolean(downloadingOrderId)} title="Download invoice PDF"
                          aria-label={`Download invoice ${value}`}
                          onClick={() => onDownloadInvoice(row.orderId!, String(value))}>
                          {downloadingOrderId === row.orderId ? "Downloading…" : value}
                        </button>
                      ) : isMoney && typeof value === "number" ? value.toFixed(2) : value}
                    </td>
                  );
                })}
              </tr>
            ))}
            {report.rows.length === 0 && (
              <tr><td colSpan={GSTR1_HEADERS.length} className="px-5 py-12 text-center text-gray-500">No reportable issued invoices found.{report.issues.length > 0 ? " Existing invoice records require GST review." : " Invoices appear here after successful issuance."}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
