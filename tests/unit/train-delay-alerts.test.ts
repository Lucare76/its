import { describe, expect, it } from "vitest";
import {
  addMinutes,
  parseTrainReference,
  serviceTrainArrival,
  shouldNotifyTrainDelay,
} from "@/lib/train-reference";
import {
  italoNapoliStatus,
  parseTrenitaliaAutocomplete,
  trenitaliaNapoliStatus,
} from "@/lib/server/train-status";

describe("parseTrainReference", () => {
  it.each([
    ["ITA 9998", "italo", "9998"],
    ["italo 8903", "italo", "8903"],
    ["ITALO9992", "italo", "9992"],
    ["FR 9613", "trenitalia", "9613"],
    ["fr 9403", "trenitalia", "9403"],
    ["FS 9505", "trenitalia", "9505"],
    ["FRECCIAROSSA 9915", "trenitalia", "9915"],
    ["FRECCIATOSSA 9180", "trenitalia", "9180"],
    ["REGIONALE 21145", "trenitalia", "21145"],
    ["IC 501", "trenitalia", "501"],
    ["INTERCITY 583", "trenitalia", "583"],
  ])("%s → %s %s", (text, operator, number) => {
    expect(parseTrainReference(text)).toMatchObject({ operator, number });
  });

  it.each(["italo da torino", "treno", "FLIXBUS", "FLX L01", "medmar 08:10", ""])("nessun treno in %s", (text) => {
    expect(parseTrainReference(text)).toBeNull();
  });
});

describe("serviceTrainArrival", () => {
  it("usa il campo del treno delle email agenzie", () => {
    expect(serviceTrainArrival({ direction: "arrival", time: "13:00:00", train_arrival_number: "ITA 9998", train_arrival_time: "12:48:00" }))
      .toMatchObject({ operator: "italo", number: "9998", scheduledTime: "12:48" });
  });

  it("legge le note dell'import Excel quando il servizio parte dalla stazione", () => {
    const notes = "Pickup: 13:20 | Riga originale 12 | Da: stz | A: hotel felix | Flight: fr 9613 | Cliente: rossi";
    expect(serviceTrainArrival({ direction: "arrival", time: "13:20:00", notes }))
      .toMatchObject({ operator: "trenitalia", number: "9613", scheduledTime: "13:20" });
  });

  it("ignora partenze e servizi non dalla stazione", () => {
    expect(serviceTrainArrival({ direction: "departure", train_arrival_number: "FR 9613" })).toBeNull();
    expect(serviceTrainArrival({ direction: "arrival", notes: "Da: porto | Flight: fr 9613" })).toBeNull();
  });
});

describe("shouldNotifyTrainDelay", () => {
  it("avvisa dalla soglia, poi solo se peggiora di 20 minuti", () => {
    expect(shouldNotifyTrainDelay(null, { delayMin: 10, cancelled: false })).toBe(false);
    expect(shouldNotifyTrainDelay(null, { delayMin: 15, cancelled: false })).toBe(true);
    expect(shouldNotifyTrainDelay({ lastDelayMin: 20, cancelledNotified: false }, { delayMin: 35, cancelled: false })).toBe(false);
    expect(shouldNotifyTrainDelay({ lastDelayMin: 20, cancelledNotified: false }, { delayMin: 40, cancelled: false })).toBe(true);
  });

  it("avvisa una sola volta per la soppressione", () => {
    expect(shouldNotifyTrainDelay({ lastDelayMin: 30, cancelledNotified: false }, { delayMin: 0, cancelled: true })).toBe(true);
    expect(shouldNotifyTrainDelay({ lastDelayMin: 30, cancelledNotified: true }, { delayMin: 0, cancelled: true })).toBe(false);
  });

  it("addMinutes gestisce la mezzanotte", () => {
    expect(addMinutes("23:50", 25)).toBe("00:15");
  });
});

describe("fonti: formati reali osservati il 3/12/2026", () => {
  it("ViaggiaTreno autocomplete", () => {
    expect(parseTrenitaliaAutocomplete("9613 - MILANO CENTRALE - 03/12/26|9613-S01700-1796252400000\n"))
      .toEqual([{ number: "9613", originCode: "S01700", dateMs: "1796252400000" }]);
    expect(parseTrenitaliaAutocomplete("")).toEqual([]);
  });

  it("ViaggiaTreno andamento: ritardo all'arrivo a Napoli Centrale", () => {
    const status = trenitaliaNapoliStatus({
      ritardo: 62,
      provvedimento: 0,
      fermate: [
        { stazione: "NAPOLI AFRAGOLA", id: "S09988", arrivo_teorico: 1796298600000, ritardo: 69, ritardoArrivo: 67, actualFermataType: 1 },
        { stazione: "NAPOLI CENTRALE", id: "S09218", arrivo_teorico: 1796299800000, ritardo: 62, ritardoArrivo: 62, actualFermataType: 1 },
      ],
    });
    expect(status).toMatchObject({ state: "ok", delayMin: 62, cancelled: false, station: "NAPOLI CENTRALE", scheduledArrival: "13:10", expectedArrival: "14:12" });
  });

  it("ViaggiaTreno: treno che non ferma a Napoli", () => {
    expect(trenitaliaNapoliStatus({ fermate: [{ stazione: "ROMA TERMINI", id: "S08409" }] }).state).toBe("not_found");
  });

  it("Italo: treno non ancora in viaggio", () => {
    expect(italoNapoliStatus({ IsEmpty: true, TrainSchedule: null }).state).toBe("not_running");
  });

  it("Italo: arrivo a Napoli come destinazione finale", () => {
    expect(italoNapoliStatus({
      IsEmpty: false,
      TrainSchedule: { ArrivalStation: "NAC", ArrivalStationDescription: "Napoli", ArrivalDate: "21:47", Distruption: { DelayAmount: 87 }, StazioniFerme: [] },
    })).toMatchObject({ state: "ok", delayMin: 87, scheduledArrival: "21:47", expectedArrival: "23:14" });
  });

  it("Italo: Napoli come fermata intermedia", () => {
    expect(italoNapoliStatus({
      IsEmpty: false,
      TrainSchedule: {
        ArrivalStation: "SAL",
        ArrivalDate: "15:10",
        Distruption: { DelayAmount: 20 },
        StazioniFerme: [{ LocationCode: "NAF", LocationDescription: "Napoli Afragola", EstimatedArrivalTime: "14:20" }],
      },
    })).toMatchObject({ state: "ok", delayMin: 20, station: "Napoli Afragola", scheduledArrival: "14:20", expectedArrival: "14:40" });
  });
});

describe("GET /api/cron/train-delays", () => {
  it("rifiuta senza CRON_SECRET e non fa nulla senza configurazione", async () => {
    const { GET } = await import("@/app/api/cron/train-delays/route");
    const { NextRequest } = await import("next/server");
    process.env.CRON_SECRET = "s3cret";
    delete process.env.TRAIN_DELAY_TENANT_ID;
    delete process.env.TRAIN_DELAY_ALERT_EMAILS;
    const denied = await GET(new NextRequest("http://localhost/api/cron/train-delays"));
    expect(denied.status).toBe(401);
    const skipped = await GET(new NextRequest("http://localhost/api/cron/train-delays", { headers: { authorization: "Bearer s3cret" } }));
    expect(skipped.status).toBe(200);
    expect((await skipped.json()).skipped).toBeTruthy();
  });
});
