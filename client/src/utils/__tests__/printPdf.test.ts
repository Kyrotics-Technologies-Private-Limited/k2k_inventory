import { afterEach, describe, expect, it, vi } from "vitest";
import { printPdf } from "../printPdf";

function setup() {
  const viewer = { addEventListener: vi.fn(), focus: vi.fn(), print: vi.fn() };
  const frame = { title: "", style: { cssText: "" }, src: "", onload: () => {}, onerror: () => {},
    contentWindow: viewer, remove: vi.fn() };
  const appendChild = vi.fn();
  vi.stubGlobal("document", { createElement: vi.fn(() => frame), body: { appendChild } });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:original-pdf");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { viewer, frame, appendChild, create, revoke };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Native PDF printing (invoices and labels)", () => {
  it("prints original PDF bytes once and cleans up after printing", async () => {
    const { viewer, frame, appendChild, create, revoke } = setup();
    const pdf = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    const result = printPdf(pdf, "Shipping label print preview");
    expect(create).toHaveBeenCalledWith(pdf);
    expect(appendChild).toHaveBeenCalledWith(frame);
    expect(frame.src).toBe("blob:original-pdf");
    frame.onload();
    await result;
    expect(viewer.focus).toHaveBeenCalledOnce();
    expect(viewer.print).toHaveBeenCalledOnce();
    viewer.addEventListener.mock.calls[0][1]();
    expect(frame.remove).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith(frame.src);
  });

  it("cleans up the failed print viewer without printing", async () => {
    const { viewer, frame, revoke } = setup();
    const result = printPdf(new Blob(), "Invoice print preview");
    frame.onerror();
    await expect(result).rejects.toThrow("Unable to open PDF for printing");
    expect(viewer.print).not.toHaveBeenCalled();
    expect(frame.remove).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith(frame.src);
  });

  it("cancels a pending print when the order is replaced or unmounted", async () => {
    const { viewer, frame, revoke } = setup();
    const controller = new AbortController();
    const result = printPdf(new Blob(), "Shipping label print preview", controller.signal);
    controller.abort();
    frame.onload();
    await expect(result).rejects.toThrow();
    expect(viewer.print).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledOnce();
  });
});
