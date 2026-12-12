"use client";

import { useMemo, useState } from "react";
import { formatPassengerCoverage, normText, type MarioRow } from "@/lib/mario-comparison";
import type { VroomPassengerCoverage } from "@/lib/vroom-input";

export type GiornataLine = {
  row: MarioRow;
  serviceId: string | null;
  planDriver: string | null;
  planVehicle?: string | null;
  partialCoverage?: VroomPassengerCoverage;
  service: { time: string | null; customer_name: string | null; hotel_name: string | null; pax: number | null; direction?: string | null } | null;
};
export type ExtraPlanService = {
  id: string; time: string | null; customer_name: string | null; hotel_name: string | null; pax: number | null;
  direction: string | null; driver: string | null; vehicle: string | null;
  partialCoverage?: VroomPassengerCoverage;
};

type PlanEntry = {
  key: string; time: string; label: string; place: string; pax: number | null; vehicle: string | null;
  partialCoverage?: VroomPassengerCoverage;
  marioDrivers: string[] | null; // null = servizio non presente nella lista di Mario
};

const timeKey = (value: string | null | undefined) => (value ?? "").slice(0, 5) || "--:--";
/** Un gruppo diviso ha più autisti del piano, scritti "A + B". */
const planNames = (value: string | null | undefined) => (value ? value.split(" + ") : []);
const hasPlanDriver = (value: string | null | undefined, driver: string) => planNames(value).includes(driver);

/**
 * Giornata per autista affiancata: a sinistra i servizi che Mario dà all'autista,
 * a destra quelli che il piano dà all'autista "corrispondente" (stesso giro).
 * Verde = servizio presente in entrambe le colonne.
 */
export function GiornataPerAutista({ lines, extraPlan, giroMap }: {
  lines: GiornataLine[];
  extraPlan: ExtraPlanService[];
  giroMap: Array<{ mario: string; plan: string; shared: number }>;
}) {
  const marioDrivers = useMemo(() => {
    const names = new Map<string, string>();
    for (const line of lines) for (const name of line.row.drivers) names.set(normText(name), name);
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1], "it"));
  }, [lines]);
  const planDrivers = useMemo(() => {
    const names = new Set<string>();
    for (const line of lines) for (const name of planNames(line.planDriver)) names.add(name);
    for (const extra of extraPlan) if (extra.driver) names.add(extra.driver);
    return [...names].sort((a, b) => a.localeCompare(b, "it"));
  }, [lines, extraPlan]);

  const defaultPlan = (marioKey: string) => giroMap.find((g) => normText(g.mario) === marioKey)?.plan ?? "";
  const [override, setOverride] = useState<Record<string, string>>({});

  function marioColumn(marioKey: string) {
    return lines
      .filter((line) => line.row.drivers.some((name) => normText(name) === marioKey))
      .sort((a, b) => timeKey(a.row.time).localeCompare(timeKey(b.row.time)));
  }

  function planColumn(planDriver: string): PlanEntry[] {
    if (!planDriver) return [];
    const fromLines: PlanEntry[] = lines
      .filter((line) => hasPlanDriver(line.planDriver, planDriver))
      .map((line) => ({
        key: `l${line.row.rowNumber}`,
        time: timeKey(line.service?.time ?? line.row.time),
        label: line.row.nominativo || line.row.cliente,
        place: `${line.row.da} → ${line.row.a}`,
        pax: line.service?.pax ?? line.row.pax,
        vehicle: line.planVehicle ?? null,
        partialCoverage: line.partialCoverage,
        marioDrivers: line.row.drivers,
      }));
    const fromExtra: PlanEntry[] = extraPlan
      .filter((extra) => extra.driver === planDriver)
      .map((extra) => ({
        key: `e${extra.id}`,
        time: timeKey(extra.time),
        label: extra.customer_name ?? "",
        place: `${extra.direction === "departure" ? "partenza da" : "arrivo a"} ${extra.hotel_name ?? "?"}`,
        pax: extra.pax,
        vehicle: extra.vehicle,
        partialCoverage: extra.partialCoverage,
        marioDrivers: null,
      }));
    return [...fromLines, ...fromExtra].sort((a, b) => a.time.localeCompare(b.time));
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">
        Per ogni autista di Mario, a destra c&apos;è l&apos;autista del piano con più servizi in comune (puoi cambiarlo).
        <span className="ml-1 rounded bg-emerald-100 px-1 text-emerald-800">verde</span> = servizio in tutte e due le colonne.
        A destra, &quot;fuori lista&quot; sono servizi del gestionale che nella lista di Mario non ci sono.
      </p>
      {marioDrivers.map(([marioKey, marioName]) => {
        const planDriver = override[marioKey] ?? defaultPlan(marioKey);
        const left = marioColumn(marioKey);
        const right = planColumn(planDriver);
        const vehicles = [...new Set(right.map((entry) => entry.vehicle).filter(Boolean))];
        const shared = left.filter((line) => !line.partialCoverage && planDriver && hasPlanDriver(line.planDriver, planDriver)).length;
        const partial = right.filter((entry) => entry.partialCoverage).length;
        return (
          <div key={marioKey} className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-3 py-2">
              <span className="text-sm font-bold">{marioName}</span>
              <span className="text-xs text-slate-500">Mario: {left.length} servizi</span>
              <span className="ml-auto text-xs text-slate-500">Piano:</span>
              <select className="input-saas" value={planDriver} onChange={(e) => setOverride((current) => ({ ...current, [marioKey]: e.target.value }))}>
                <option value="">— nessuno —</option>
                {planDrivers.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <span className="text-xs text-slate-500">{partial ? `Completi: ${right.length - partial} · Parziali: ${partial}` : `${right.length} servizi`}{vehicles.length ? ` · ${vehicles.join(", ")}` : ""} · {shared} in comune</span>
            </div>
            <div className="grid gap-0 md:grid-cols-2">
              <ul className="divide-y divide-slate-100 border-slate-100 text-sm md:border-r">
                {left.map((line) => {
                  const together = Boolean(!line.partialCoverage && planDriver && hasPlanDriver(line.planDriver, planDriver));
                  return (
                    <li key={line.row.rowNumber} className={`flex gap-2 px-3 py-1.5 ${together ? "bg-emerald-50" : ""}`}>
                      <span className="w-11 shrink-0 font-semibold">{timeKey(line.row.time)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{line.row.nominativo || line.row.cliente}</span>
                        <span className="block truncate text-xs text-slate-500">{line.row.da} → {line.row.a} · {line.row.pax ?? "?"} pax{line.row.drivers.length > 1 ? ` · con ${line.row.drivers.filter((n) => normText(n) !== marioKey).join(", ")}` : ""}</span>
                      </span>
                      <span className="shrink-0 text-xs">
                        {line.partialCoverage ? <span className="text-amber-900">{formatPassengerCoverage(line.partialCoverage)}</span>
                          : !line.serviceId ? <span className="text-slate-400">non nel gestionale</span>
                          : together ? null
                          : line.planDriver ? <span className="text-amber-800">piano: {line.planDriver}</span>
                          : <span className="text-red-700">piano: nessuno</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <ul className="divide-y divide-slate-100 text-sm">
                {right.length === 0 ? <li className="px-3 py-2 text-xs text-slate-400">Nessun servizio nel piano.</li> : null}
                {right.map((entry) => {
                  const together = Boolean(!entry.partialCoverage && entry.marioDrivers?.some((name) => normText(name) === marioKey));
                  return (
                    <li key={entry.key} className={`flex gap-2 px-3 py-1.5 ${together ? "bg-emerald-50" : ""}`}>
                      <span className="w-11 shrink-0 font-semibold">{entry.time}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{entry.label}</span>
                        <span className="block truncate text-xs text-slate-500">{entry.place} · {entry.pax ?? "?"} pax</span>
                      </span>
                      <span className="shrink-0 text-xs">
                        {entry.partialCoverage ? <span className="text-amber-900">{formatPassengerCoverage(entry.partialCoverage)}</span>
                          : together ? null
                          : entry.marioDrivers ? <span className="text-amber-800">Mario: {entry.marioDrivers.join(" + ")}</span>
                          : <span className="text-slate-400">fuori lista</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        );
      })}
    </div>
  );
}
