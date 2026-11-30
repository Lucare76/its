type Fill = {
  id: string; fuel_date: string; km_at_fuel: number | null; liters: number | null;
  cost: number | null; gross_cost: number | null; driver_name: string | null;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function estimateConsumption(rows: Fill[], min: number | null, max: number | null) {
  const sorted = [...rows].filter(row => row.km_at_fuel != null && row.liters != null)
    .sort((a, b) => a.fuel_date.localeCompare(b.fuel_date) || a.km_at_fuel! - b.km_at_fuel!);

  const estimates = sorted.slice(1).map((row, index) => {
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
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);

  // La mediana non viene distorta da uno o due rifornimenti anomali.
  const typical = estimates.length >= 4 ? median(estimates.map(row => row.liters_per_100km)) : null;
  const deviations = typical == null ? [] : estimates.map(row => Math.abs(row.liters_per_100km - typical));
  const mad = deviations.length ? median(deviations) : 0;
  const automaticTolerance = typical == null ? null : Math.max(1.5, typical * 0.18, mad * 3);

  return estimates.map(row => {
    const belowRange = min != null && row.liters_per_100km < min;
    const aboveRange = max != null && row.liters_per_100km > max;
    const unusualTrend = typical != null && automaticTolerance != null
      && Math.abs(row.liters_per_100km - typical) > automaticTolerance;
    const anomalyReason = belowRange ? "sotto l'intervallo impostato"
      : aboveRange ? "sopra l'intervallo impostato"
      : unusualTrend ? "fuori andamento abituale (" + typical.toFixed(2) + " L/100 km)"
      : null;
    return { ...row, anomaly: anomalyReason != null, anomaly_reason: anomalyReason };
  });
}
