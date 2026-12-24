import React, { useState, useEffect } from "react";
import PageHeader from "../../components/common/PageHeader";
import Loader from "../../components/common/Loader";
import Gstr1SalesTable from "../../components/admin/Gstr1SalesTable";
import { ArrowDownTrayIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import api from "../../services/api/api";
import { orderApi } from "../../services/api/orderApi";
import { toast } from "react-toastify";
import { appendGstr1Worksheets, GSTR1_ALL_HISTORY_PARAMS, type Gstr1Report } from "../../utils/gstr1Export";

const formatDate = (date: string) => date.split("-").reverse().join("/");

const Reports: React.FC = () => {
  const [report, setReport] = useState<Gstr1Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [downloadingOrderId, setDownloadingOrderId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const validRange = Boolean(startDate && endDate && startDate <= endDate);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setReport(null);
    setLoading(true);
    api.get<Gstr1Report>("/admin/reports/gstr1", {
      params: GSTR1_ALL_HISTORY_PARAMS,
      signal: controller.signal,
    }).then(({data}) => {
      if (!controller.signal.aborted) setReport(data);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) {
        console.error("Error fetching sales report:", err);
        setError("Could not load the sales report. Please refresh the page and try again.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, []);

  const handleDownloadInvoice = async (orderId: string, invoiceNo: string) => {
    if (downloadingOrderId) return;
    setDownloadingOrderId(orderId);
    try {
      await orderApi.downloadInvoiceFile(orderId, invoiceNo.replace(/[^a-zA-Z0-9_-]/g, "_"));
    } catch {
      toast.error("Could not download the invoice PDF");
    } finally {
      setDownloadingOrderId(null);
    }
  };

  const handleExportExcel = async () => {
    if (loading || exporting || !report || !validRange) return;
    setExporting(true);
    try {
      const [XLSX, { saveAs }, {data: exportReport}] = await Promise.all([
        import("xlsx"), import("file-saver"),
        api.get<Gstr1Report>("/admin/reports/gstr1", { params: { startDate, endDate } }),
      ]);
      const workbook = XLSX.utils.book_new();
      const period = formatDate(startDate) + " - " + formatDate(endDate);
      appendGstr1Worksheets(XLSX, workbook, exportReport, period);
      if (exportReport.issues.length) toast.warning("GSTR-1 has invoices requiring review. Check the GST Review worksheet.");
      if (!exportReport.rows.length) toast.info("No reportable issued invoices in the selected dates.");
      const excelBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
      saveAs(new Blob([excelBuffer], { type: "application/octet-stream" }), `invoices_report_${startDate}_to_${endDate}.xlsx`);
      setExportOpen(false);
    } catch (err) {
      console.error("Error exporting Excel:", err);
      toast.error("Error exporting data. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="container mx-auto space-y-6 px-4 py-8">
      <PageHeader
        title="Sales Reports"
        description="View and export issued sales invoices by invoice date"
        actions={
          <button type="button"
            className="inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-green-600 hover:bg-green-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-green-500 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={loading || exporting || !report}
            onClick={() => { setStartDate(""); setEndDate(""); setExportOpen(true); }}>
            <ArrowDownTrayIcon className="h-5 w-5 mr-2" />
            {exporting ? "Exporting..." : "Export Report"}
          </button>
        }
      />
      <Dialog open={exportOpen} onClose={() => { if (!exporting) setExportOpen(false); }} className="relative z-50">
        <div className="fixed inset-0 bg-black/40" aria-hidden="true" />
        <div className="fixed inset-0 flex items-center justify-center p-4">
          <DialogPanel className="w-full max-w-lg rounded-lg bg-white p-6 shadow-xl">
        <DialogTitle className="text-lg font-semibold text-gray-900">Export Sales Report</DialogTitle>
        <p className="mt-1 text-sm text-gray-600">Select the invoice dates to include in the Excel report.</p>
        <form onSubmit={e => { e.preventDefault(); void handleExportExcel(); }}>
        <div className="my-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="startDate" className="block text-sm font-medium text-gray-700 mb-1">Start Date</label>
            <input required disabled={exporting} type="date" id="startDate" value={startDate} max={endDate || undefined}
              onChange={e => setStartDate(e.target.value)}
              className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"/>
          </div>
          <div>
            <label htmlFor="endDate" className="block text-sm font-medium text-gray-700 mb-1">End Date</label>
            <input required disabled={exporting} type="date" id="endDate" value={endDate} min={startDate || undefined}
              onChange={e => setEndDate(e.target.value)}
              className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"/>
          </div>
        </div>
        <div className="flex justify-end gap-3">
          <button type="button" disabled={exporting} onClick={() => setExportOpen(false)} className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={!validRange || exporting} className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50">{exporting ? "Exporting..." : "Download Excel"}</button>
        </div>
        </form>
          </DialogPanel>
        </div>
      </Dialog>

      {error ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>
      ) : loading || !report ? (
        <Loader text="Loading reports data..." />
      ) : (
        <>
          {report.issues.length > 0 && (
            <div role="alert" className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-300 rounded-lg text-amber-800 text-sm">
              <ExclamationTriangleIcon className="h-5 w-5 shrink-0 mt-0.5" />
              <div><strong>{report.issues.length} GST review record{report.issues.length === 1 ? "" : "s"}.</strong>{" "}
                {report.summary.excludedCount} excluded. Check the GST Review worksheet before using the report for filing.
                <ul className="mt-2 list-disc pl-4">
                  {[...new Set(report.issues.map(issue => issue.reason))].map(reason => (
                    <li key={reason}>{reason} ({report.issues.filter(issue => issue.reason === reason).length})</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <Gstr1SalesTable report={report} downloadingOrderId={downloadingOrderId} onDownloadInvoice={handleDownloadInvoice} />
        </>
      )}
    </div>
  );
};

export default Reports;
