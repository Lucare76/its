"use client";

/** Tabella del Foglio di Mario: una riga compatta per servizio, come la sua lista Excel. */
import type { FoglioDriver, FoglioRow } from "@/lib/foglio-mario";

export const FOGLIO_NO_DRIVER = "__none__";

export function FoglioMarioTable({
  visible, drivers, selected, saving, confirmed, overbooked, loading, onToggle, onToggleAll, onDriver,
}: {
  visible: FoglioRow[];
  drivers: FoglioDriver[];
  selected: Set<string>;
  saving: Set<string>;
  confirmed: boolean;
  overbooked: Set<string>;
  loading: boolean;
  onToggle: (serviceId: string) => void;
  onToggleAll: () => void;
  onDriver: (serviceId: string, value: string) => void;
}) {
  const allVisibleSelected = visible.length > 0 && visible.every((row) => selected.has(row.service_id));
  const driverOptions = drivers.map((driver) => (
    <option key={driver.id} value={driver.id}>{driver.name}{driver.slots.length ? "" : " (senza mezzo)"}</option>
  ));
  const NO_DRIVER = FOGLIO_NO_DRIVER;
  return (
    <>
      <p className="text-xs text-slate-500">
        <span className="rounded bg-blue-600 px-1 font-bold text-white">ARR</span> = arrivo, <span className="rounded bg-amber-500 px-1 font-bold text-white">PAR</span> = partenza.
        Righe gialle = senza autista, rosse = mezzo troppo pieno. Nel menu autista basta scrivere le prime lettere.
      </p>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[1100px] table-fixed border-collapse text-[13px] leading-tight">
          <colgroup>
            <col className="w-8" />
            <col className="w-40" />
            <col className="w-14" />
            <col className="w-11" />
            <col className="w-32" />
            <col className="w-11" />
            <col className="w-32" />
            <col className="w-40" />
            <col className="w-40" />
            <col className="w-28" />
            <col />
          </colgroup>
          <thead className="sticky top-0 z-[1] bg-slate-100 text-left text-[11px] uppercase text-slate-600">
            <tr>
              <th className="px-2 py-1.5"><input type="checkbox" aria-label="Seleziona tutte le righe visibili" checked={allVisibleSelected}
                onChange={onToggleAll} /></th>
              <th className="px-1 py-1.5">Autista</th>
              <th className="px-1 py-1.5">Inizio</th>
              <th className="px-1 py-1.5">Tipo</th>
              <th className="px-1 py-1.5">Flight</th>
              <th className="px-1 py-1.5 text-right">Pax</th>
              <th className="px-2 py-1.5">Cliente</th>
              <th className="px-1 py-1.5">Da</th>
              <th className="px-1 py-1.5">A</th>
              <th className="px-1 py-1.5">Mezzo</th>
              <th className="px-1 py-1.5">Nominativo – note</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const over = row.group_id ? overbooked.has(row.group_id) : false;
              const busy = saving.has(row.service_id);
              const nominativo = [row.customer, row.notes].filter(Boolean).join(" · ");
              return (
                <tr key={row.service_id} className={`border-t border-slate-100 ${over ? "bg-red-50" : !row.driver_id ? "bg-amber-50/70" : "hover:bg-slate-50"} ${busy ? "opacity-50" : ""}`}>
                  <td className="px-2 py-0.5"><input type="checkbox" aria-label={`Seleziona ${row.customer}`} checked={selected.has(row.service_id)}
                    onChange={() => onToggle(row.service_id)} /></td>
                  <td className="px-1 py-0.5">
                    <select className="block w-full truncate rounded border border-slate-300 bg-white px-1 py-0.5 text-[13px] font-semibold" value={row.driver_id ?? NO_DRIVER}
                      disabled={busy || !confirmed} onChange={(e) => onDriver(row.service_id, e.target.value)}
                      title="Scrivi le prime lettere del nome per sceglierlo">
                      <option value={NO_DRIVER}>—</option>
                      {driverOptions}
                    </select>
                  </td>
                  <td className="px-1 py-0.5 font-mono font-semibold">{row.time ?? "—"}</td>
                  <td className="px-1 py-0.5">
                    <span className={`inline-block w-9 rounded text-center text-[11px] font-bold text-white ${row.kind === "ARRIVO" ? "bg-blue-600" : row.kind === "PARTENZA" ? "bg-amber-500" : "bg-slate-400"}`}
                      title={row.kind === "ARRIVO" ? "Arrivo" : row.kind === "PARTENZA" ? "Partenza" : "Altro servizio"}>
                      {row.kind === "ARRIVO" ? "ARR" : row.kind === "PARTENZA" ? "PAR" : "ALT"}
                    </span>
                  </td>
                  <td className="truncate px-1 py-0.5" title={row.connection}>{row.connection}</td>
                  <td className="px-1 py-0.5 text-right font-semibold">{row.pax}</td>
                  <td className="truncate px-2 py-0.5" title={row.client}>{row.client}</td>
                  <td className="truncate px-1 py-0.5" title={row.from}>{row.from}</td>
                  <td className="truncate px-1 py-0.5" title={row.to}>{row.to}</td>
                  <td className={`truncate px-1 py-0.5 ${over ? "font-bold text-red-700" : ""}`} title={over ? "Mezzo troppo pieno" : row.vehicle_label ?? ""}>{row.vehicle_label ?? ""}{over ? " !" : ""}</td>
                  <td className="truncate px-1 py-0.5" title={nominativo}>{nominativo}</td>
                </tr>
              );
            })}
            {!visible.length ? (
              <tr><td colSpan={11} className="p-6 text-center text-slate-500">{loading ? "Carico…" : "Nessun servizio con questi filtri."}</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

    </>
  );
}
