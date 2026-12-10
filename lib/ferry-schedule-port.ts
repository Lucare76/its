/**
 * Porto d'imbarco sull'isola ricavato dagli orari ufficiali (tabella ferry_schedules):
 * compagnia + orario di partenza (+ validità per data e giorno della settimana).
 * Restituisce il porto solo se la corsa è unica; se ci sono corse alla stessa ora
 * da porti diversi o nessuna corsa, null (decide la regola di riserva).
 */
export type FerryScheduleRow = {
  company: string;
  departure_port: string;
  departure_time: string;
  direction: string;
  days_of_week: number[] | null;
  valid_from: string | null;
  valid_to: string | null;
};

const PORT_LABEL: Record<string, string> = {
  ischia_porto: "Ischia Porto",
  casamicciola: "Casamicciola",
  forio: "Forio",
};

const hhmm = (value: string) => value.trim().slice(0, 5).padStart(5, "0");

export function buildDeparturePortLookup(rows: FerryScheduleRow[], date: string) {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  const valid = rows.filter((row) =>
    row.direction === "ischia_to_mainland" &&
    PORT_LABEL[row.departure_port] &&
    (!row.days_of_week || row.days_of_week.length === 0 || row.days_of_week.includes(day)) &&
    (!row.valid_from || row.valid_from <= date) &&
    (!row.valid_to || row.valid_to >= date));
  return (company: string, departureTime: string): string | null => {
    const companyKey = company.trim().toLowerCase();
    const time = hhmm(departureTime);
    const ports = new Set(valid
      .filter((row) => row.company.trim().toLowerCase() === companyKey && hhmm(row.departure_time) === time)
      .map((row) => PORT_LABEL[row.departure_port]));
    return ports.size === 1 ? [...ports][0] : null;
  };
}
