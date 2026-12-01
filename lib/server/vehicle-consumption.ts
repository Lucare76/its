type Fill = {
  id: string; fuel_date: string; km_at_fuel: number | null; liters: number | null;
  cost: number | null; gross_cost: number | null; driver_name: string | null;
};

type ConsumptionEstimate = Fill & {
  previous_id: string;
  previous_km_at_fuel: number;
  km_at_fuel: number;
  liters: number;
  cost: number | null;
  unit_cost: number | null;
  distance_km: number;
  calculation_available: boolean;
  calculation_error: string | null;
  liters_per_100km: number | null;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function estimateConsumption(rows: Fill[], min: number | null, max: number | null) {
  const sorted = [...rows].filter(row => row.km_at_fuel != null && row.liters != null)
    .sort((a, b) => a.fuel_date.localeCompare(b.fuel_date) || a.km_at_fuel! - b.km_at_fuel!);

  const estimates: ConsumptionEstimate[] = sorted.slice(1).map((row, index) => {
    const previous = sorted[index]!;
    const distance = Number(row.km_at_fuel) - Number(previous.km_at_fuel);
    const liters = Number(row.liters);
    const cost = row.gross_cost ?? row.cost;
    const base = {
      ...row,
      previous_id: previous.id,
      previous_km_at_fuel: Number(previous.km_at_fuel),
      km_at_fuel: Number(row.km_at_fuel),
      liters,
      cost,
      unit_cost: cost == null || liters <= 0 ? null : Math.round(Number(cost) / liters * 10000) / 10000,
      distance_km: distance,
    };

    if (liters <= 0) return { ...base, calculation_available: false, calculation_error: "litri non validi", liters_per_100km: null };
    if (distance <= 0) {
      return { ...base, calculation_available: false,
        calculation_error: "chilometraggio inferiore o uguale al rifornimento precedente (" + base.previous_km_at_fuel.toLocaleString("it-IT") + " km)",
        liters_per_100km: null };
    }
    if (distance < 20) return { ...base, calculation_available: false, calculation_error: "distanza troppo breve per una stima affidabile", liters_per_100km: null };

    return { ...base, calculation_available: true, calculation_error: null,
      liters_per_100km: Math.round(liters / distance * 10000) / 100 };
  });

  const comparable = estimates.filter((row): row is ConsumptionEstimate & { liters_per_100km: number } =>
    row.calculation_available && row.liters_per_100km != null);
  const typical = comparable.length >= 4 ? median(comparable.map(row => row.liters_per_100km)) : null;
  const deviations = typical == null ? [] : comparable.map(row => Math.abs(row.liters_per_100km - typical));
  const mad = deviations.length ? median(deviations) : 0;
  const automaticTolerance = typical == null ? null : Math.max(1.5, typical * 0.18, mad * 3);

  return estimates.map(row => {
    if (!row.calculation_available) return { ...row, anomaly: true, anomaly_reason: row.calculation_error };
    const value = row.liters_per_100km!;
    const belowRange = min != null && value < min;
    const aboveRange = max != null && value > max;
    const unusualTrend = typical != null && automaticTolerance != null && Math.abs(value - typical) > automaticTolerance;
    const anomalyReason = belowRange ? "sotto l'intervallo impostato"
      : aboveRange ? "sopra l'intervallo impostato"
      : unusualTrend ? "fuori andamento abituale (" + typical.toFixed(2) + " L/100 km)"
      : null;
    return { ...row, anomaly: anomalyReason != null, anomaly_reason: anomalyReason };
  });
}
