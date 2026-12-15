import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Factory, X } from "lucide-react";
import { postOilProduction, stockError } from "../../../services/api/stockApi";
import ProductionLotFlow from "./ProductionLotFlow";

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const fieldClass = "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200 disabled:bg-slate-50";
const weights = [
  { key: "seed", label: "Mustard seed used (kg)", min: 0.001 },
  { key: "oil", label: "Actual oil yield (kg)", min: 0 },
  { key: "cake", label: "Actual oil cake yield (kg)", min: 0 },
] as const;

function scaledQuantity(value: string) {
  return value.trim() === "" ? NaN : Math.round(Number(value) * 1000);
}

export default function OilProductionForm({ seedAvailable, gramsPerLitre, refreshing, onPosted }: {
  seedAvailable: number;
  gramsPerLitre: number;
  refreshing: boolean;
  onPosted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const operationId = useRef<string | null>(null);
  const [productionTime, setProductionTime] = useState("");
  const [mass, setMass] = useState({ seed: "", oil: "", cake: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const seedGrams = scaledQuantity(mass.seed);
  const oilGrams = scaledQuantity(mass.oil);
  const cakeGrams = scaledQuantity(mass.cake);
  const millilitres = Math.round(oilGrams * 1000 / gramsPerLitre);
  const validMass = [seedGrams, oilGrams, cakeGrams].every(Number.isSafeInteger)
    && seedGrams > 0 && oilGrams >= 0 && cakeGrams >= 0;
  const validVolume = Number.isSafeInteger(millilitres) && (oilGrams === 0 ? millilitres === 0 : millilitres > 0);
  const canPost = productionTime !== "" && validMass && validVolume && seedGrams <= seedAvailable;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPost || refreshing || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      operationId.current ??= crypto.randomUUID();
      const { replayed } = await postOilProduction({
        operationId: operationId.current,
        producedAt: `${productionTime}+05:30`,
        seedGrams,
        oilGrams,
        cakeGrams,
      });
      operationId.current = null;
      setNotice(replayed ? "Production lot was already posted." : "Production lot posted.");
      setProductionTime("");
      setMass({ seed: "", oil: "", cake: "" });
      onPosted();
    } catch (error) {
      setError(stockError(error, "Unable to confirm the lot posting. Retry with the same values to check the original submission."));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setError("");
          setNotice("");
          setOpen(true);
        }}
        className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700"
      >
        <Factory size={18} />
        Record production lot
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 bg-emerald-50/60 px-5 py-3.5">
        <h2 className="flex items-center gap-2.5 font-semibold text-slate-900">
          <span className="rounded-lg bg-emerald-100 p-1.5 text-emerald-700">
            <Factory size={18} />
          </span>
          Record production lot
        </h2>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200/70">
            Seed available: {numberFormat.format(seedAvailable / 1000)} kg
          </span>
          <button
            type="button"
            disabled={busy}
            aria-label="Close record production lot form"
            onClick={() => setOpen(false)}
            className="cursor-pointer rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-emerald-100/70 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <fieldset disabled={busy} className="space-y-4" onChange={() => {
          operationId.current = null;
          setError("");
          setNotice("");
        }}>
          <div className="max-w-sm">
            <label className="block space-y-1.5 text-sm font-medium text-slate-700">
              <span>Production date and time (IST)</span>
              <input required type="datetime-local" value={productionTime} className={fieldClass}
                onChange={event => setProductionTime(event.target.value)} />
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {weights.map(({ key, label, min }) => (
              <label key={key} className="block space-y-1.5 rounded-xl border border-emerald-200/70 bg-emerald-50/30 p-3.5 text-sm font-medium text-slate-700">
                <span>{label}</span>
                <input required type="number" min={min} step="0.001" value={mass[key]} className={fieldClass}
                  onChange={event => setMass(current => ({ ...current, [key]: event.target.value }))} />
              </label>
            ))}
          </div>
          {validMass && validVolume && (
            <div className="space-y-3 rounded-2xl border border-emerald-200 bg-slate-50/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-950">
                  Lot Production Preview
                </span>
                <span className="text-xs font-medium text-slate-500">
                  Seed → Oil &amp; Cake (kg) → Oil (L)
                </span>
              </div>
              <ProductionLotFlow
                seedGrams={seedGrams}
                oilGrams={oilGrams}
                oilMillilitres={millilitres}
                cakeGrams={cakeGrams}
                gramsPerLitre={gramsPerLitre}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div aria-live="polite" className="text-sm text-slate-600">
              {validMass && validVolume ? (
                <div className="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-emerald-950">
                  <p>Use <strong>{numberFormat.format(seedGrams / 1000)} kg</strong> of seed and add{" "}
                    <strong>{numberFormat.format(millilitres / 1000)} L</strong> of unpackaged oil and{" "}
                    <strong>{numberFormat.format(cakeGrams / 1000)} kg</strong> of oil cake.</p>
                </div>
              ) : <p className="text-slate-500">Enter the seed used and weigh both yields for this lot.</p>}
              {seedGrams > seedAvailable && <p className="mt-1 font-medium text-rose-700">
                Only {numberFormat.format(seedAvailable / 1000)} kg of seed available.
              </p>}
            </div>
            <button type="submit" disabled={!canPost || refreshing || busy}
              className="cursor-pointer rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
              {busy ? "Posting…" : "Post production lot"}
            </button>
          </div>
        </fieldset>
        {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm text-rose-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-700">{notice}</p>}
      </div>
    </form>
  );
}
