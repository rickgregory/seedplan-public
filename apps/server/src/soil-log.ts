/** Saves each day's soil-temperature predictions so they can be compared with what the probe then measured. */
import type { Db } from "./db";

export type SoilPredictionDay = { date: string; lead: number; soil: number | null };
export type SoilPrediction = { today: string; probe: boolean; model: SoilPredictionDay[]; shown: SoilPredictionDay[] };
export type SoilComparison = { made: string; target: string; lead: number; measured: number; model: number; shown: number };
export type SoilLead = { lead: number; days: number; shownError: number; shownBias: number; modelError: number };

const KEEP_LEADS = 30;
/** A measured day counts only if reports span this long and nearly all of them carried a soil reading. */
const FULL_DAY_MS = 20 * 3600_000, FULL_SHARE = 0.8;

/**
 * Keep the first prediction made on each day, so every lead is measured from the same point.
 * Nothing is saved without a live probe: there would be no correction to judge.
 */
export function saveSoilPredictions(db: Db, p: SoilPrediction): number {
  if (!p.probe) return 0;
  const model = new Map(p.model.map((d) => [d.date, d.soil]));
  const put = db.prepare("INSERT OR IGNORE INTO soil_predictions (made, target, lead, model, shown) VALUES (?,?,?,?,?)");
  let saved = 0;
  for (const d of p.shown) {
    const m = model.get(d.date);
    if (d.lead < 1 || d.lead > KEEP_LEADS || d.soil === null || m == null) continue;
    saved += Number(put.run(p.today, d.date, d.lead, m, d.soil).changes);
  }
  return saved;
}

/** Predictions whose day has since been fully measured. Errors are predicted minus measured, °F. */
export function soilAccuracy(db: Db, today: string): { predictionsSaved: number; leads: SoilLead[]; rows: SoilComparison[] } {
  const rows = db.prepare(`SELECT p.made, p.target, p.lead, s.soil_sum / s.soil_n AS measured, p.model, p.shown
    FROM soil_predictions p JOIN station_daily s ON s.date = p.target
    WHERE p.target < ? AND s.soil_n > 0 AND s.soil_n >= s.n * ? AND s.last_ts - s.first_ts >= ?
    ORDER BY p.target, p.lead`).all(today, FULL_SHARE, FULL_DAY_MS) as SoilComparison[];
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const leads = [...new Set(rows.map((r) => r.lead))].sort((a, b) => a - b).map((lead) => {
    const r = rows.filter((x) => x.lead === lead);
    return {
      lead, days: r.length,
      shownError: mean(r.map((x) => Math.abs(x.shown - x.measured))), shownBias: mean(r.map((x) => x.shown - x.measured)),
      modelError: mean(r.map((x) => Math.abs(x.model - x.measured))),
    };
  });
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM soil_predictions").get() as { n: number };
  return { predictionsSaved: n, leads, rows };
}
