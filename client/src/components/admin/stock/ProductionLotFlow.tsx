import { ArrowDown, Boxes, Droplets, Scale, Sprout } from "lucide-react";

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

function formatKg(grams: number) {
  return `${numberFormat.format(grams / 1000)} kg`;
}

function formatLitres(millilitres: number) {
  return `${numberFormat.format(millilitres / 1000)} L`;
}

export interface ProductionLotFlowProps {
  seedGrams: number;
  oilGrams: number;
  oilMillilitres: number;
  cakeGrams: number;
  gramsPerLitre?: number;
}

/**
 * Renders the seed-to-oil-and-cake branching flow diagram for a single mustard oil production lot.
 */
export default function ProductionLotFlow({
  seedGrams,
  oilGrams,
  oilMillilitres,
  cakeGrams,
  gramsPerLitre,
}: ProductionLotFlowProps) {
  return (
    <dl className="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)_2rem_minmax(0,1fr)] lg:grid-rows-2 lg:items-stretch lg:gap-x-0 lg:gap-y-4">
      {/* Box 1: Mustard seed used (kg) */}
      <div className="flex h-full items-start justify-between gap-2.5 rounded-2xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50/50 p-4 shadow-xs lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:h-auto lg:min-h-[124px] lg:self-center">
        <div className="min-w-0">
          <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-amber-950">
            <span>Mustard seed</span>
            <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">kg</span>
          </dt>
          <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatKg(seedGrams)}
          </dd>
          <p className="mt-1 text-xs font-medium text-amber-700/90">Raw seed input</p>
        </div>
        <span className="shrink-0 rounded-xl bg-amber-100 p-2 text-amber-700">
          <Sprout size={18} />
        </span>
      </div>

      {/* Desktop fork top connector: Seed -> Oil (kg) */}
      <div aria-hidden="true" className="relative hidden lg:col-start-2 lg:row-start-1 lg:block">
        <span className="absolute -bottom-[8px] left-0 w-1/2 border-t-2 border-slate-300" />
        <span className="absolute -bottom-[8px] left-1/2 right-1.5 top-1/2 rounded-tl-xl border-l-2 border-t-2 border-slate-300" />
        <svg width="8" height="12" viewBox="0 0 8 12" className="absolute right-0 top-1/2 -translate-y-1/2 text-emerald-500">
          <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
        </svg>
      </div>

      {/* Desktop fork bottom connector: Seed -> Oil cake (kg) */}
      <div aria-hidden="true" className="relative hidden lg:col-start-2 lg:row-start-2 lg:block">
        <span className="absolute -top-[8px] bottom-1/2 left-1/2 right-1.5 rounded-bl-xl border-b-2 border-l-2 border-slate-300" />
        <svg width="8" height="12" viewBox="0 0 8 12" className="absolute bottom-1/2 right-0 translate-y-1/2 text-orange-500">
          <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
        </svg>
      </div>

      {/* Mobile step indicator */}
      <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-700 lg:hidden">
        <ArrowDown size={15} /> Produces oil &amp; oil cake
      </div>

      {/* Box 2: Mustard oil yield (kg) */}
      <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-emerald-200 border-l-4 border-l-emerald-500 bg-emerald-50/50 p-4 shadow-xs lg:col-start-3 lg:row-start-1">
        <div className="min-w-0">
          <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-emerald-950">
            <span>Mustard oil</span>
            <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">kg</span>
          </dt>
          <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatKg(oilGrams)}
          </dd>
          <p className="mt-1 text-xs font-medium text-emerald-700/90">Actual oil yield</p>
        </div>
        <span className="shrink-0 rounded-xl bg-emerald-100 p-2 text-emerald-700">
          <Scale size={18} />
        </span>
      </div>

      {/* Mobile step indicator */}
      <div aria-hidden="true" className="flex items-center justify-center gap-1.5 text-xs font-semibold text-teal-700 lg:hidden">
        <ArrowDown size={15} /> Converts to litres
      </div>

      {/* Desktop connector: Oil (kg) -> Oil (L) */}
      <div aria-hidden="true" className="hidden items-center lg:col-start-4 lg:row-start-1 lg:flex">
        <span className="flex-1 border-t-2 border-slate-300" />
        <svg width="8" height="12" viewBox="0 0 8 12" className="shrink-0 text-teal-500">
          <path d="M0 1 L7 6 L0 11 Z" fill="currentColor" />
        </svg>
      </div>

      {/* Box 3: Mustard oil yield (L) */}
      <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-teal-200 border-l-4 border-l-teal-500 bg-teal-50/50 p-4 shadow-xs lg:col-start-5 lg:row-start-1">
        <div className="min-w-0">
          <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-teal-950">
            <span>Mustard oil</span>
            <span className="rounded-md bg-teal-100 px-1.5 py-0.5 text-[11px] font-bold text-teal-800">Litres (L)</span>
          </dt>
          <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatLitres(oilMillilitres)}
          </dd>
          <p className="mt-1 text-xs font-medium text-teal-700/90">
            {gramsPerLitre !== undefined && Number.isFinite(gramsPerLitre)
              ? `Converted @ ${numberFormat.format(gramsPerLitre)} g/L`
              : "Added to unpackaged bulk"}
          </p>
        </div>
        <span className="shrink-0 rounded-xl bg-teal-100 p-2 text-teal-700">
          <Droplets size={18} />
        </span>
      </div>

      {/* Mobile divider for by-product */}
      <div aria-hidden="true" className="flex items-center justify-center gap-1.5 pt-1 text-xs font-semibold text-orange-700 lg:hidden">
        <ArrowDown size={15} /> By-product from mustard seed
      </div>

      {/* Box 4: Oil cake yield (kg) */}
      <div className="flex h-full min-h-[124px] items-start justify-between gap-2.5 rounded-2xl border border-orange-200 border-l-4 border-l-orange-500 bg-orange-50/50 p-4 shadow-xs lg:col-start-3 lg:row-start-2">
        <div className="min-w-0">
          <dt className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-orange-950">
            <span>Oil cake</span>
            <span className="rounded-md bg-orange-100 px-1.5 py-0.5 text-[11px] font-bold text-orange-800">kg</span>
          </dt>
          <dd className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatKg(cakeGrams)}
          </dd>
          <p className="mt-1 text-xs font-medium text-orange-700/90">Milling by-product</p>
        </div>
        <span className="shrink-0 rounded-xl bg-orange-100 p-2 text-orange-700">
          <Boxes size={18} />
        </span>
      </div>
    </dl>
  );
}
