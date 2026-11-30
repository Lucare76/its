type Fill = {
  id: string; fuel_date: string; km_at_fuel: number | null; liters: number | null;
  cost: number | null; gross_cost: number | null; driver_name: string | null;
};

export function estimateConsumption(rows: Fill[], min: number | null, max: number | null) {
  const sorted = [...rows].filter(row => row.km_at_fuel != null && row.liters != null)
    .sort((a, b) => a.fuel_date.localeCompare(b.fuel_date) || a.km_at_fuel! - b.km_at_fuel!);

  return sorted.slice(1).map((row, index) => {
    const previous = sorted[index]!;
    const distance = Number(row.km_at_fuel) - Number(previous.km_at_fuel);
    const liters = Number(row.liters);
    if (distance <= 0 || liters <= 0 || distance < 20) return null;

    const value = Math.round(liters / distance * 10000) / 100;
    const cost = row.gross_cost ?? row.cost;
    return {
      ...row,
      previous_id: previous.id,
      previous_km_at_fuel: Number(previous.km_at_fuel),
      km_at_fuel: Number(row.km_at_fuel),
      liters,
      cost,
      unit_cost: cost == null ? null : Math.round(Number(cost) / liters * 10000) / 10000,
      distance_km: distance,
      liters_per_100km: value,
      anomaly: (min != null && value < min) || (max != null && value > max),
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);
}
