import { SeedInput, seedKey } from "./schemas";

/** RFC4180-ish CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const t = text.replace(/^﻿/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQuotes) {
      if (c === '"') {
        if (t[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];

/** "Jan 2026" | "2026-01" | "2026-01-15" | "" -> ISO partial date or "". */
export function normalizeDate(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s)) return s;
  const m = s.match(/^([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})$/);
  if (m) {
    const i = MONTHS.indexOf(m[1].toLowerCase());
    if (i >= 0) return `${m[2]}-${String(i + 1).padStart(2, "0")}`;
  }
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return s;
}

export function formatDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})/);
  if (!m) return iso;
  const name = MONTHS[Number(m[2]) - 1];
  return `${name[0].toUpperCase()}${name.slice(1)} ${m[1]}`;
}

const num = (s: string): number | null => {
  const n = Number(s.trim());
  return s.trim() === "" || isNaN(n) ? null : n;
};

const HEADERS = ["Plant","Plant Type","Variety","Packet Type","Supplier","Remaining Quantity","Initial Quantity","Expiration date","Purchase date"];

/** Parse an inventory CSV (header names matched case-insensitively; extra columns ignored). */
export function parseSeedCsv(text: string): SeedInput[] {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name: string) => header.indexOf(name.toLowerCase());
  if (idx("Plant") < 0) throw new Error(`CSV is missing a "Plant" column. Expected: ${HEADERS.join(", ")}`);
  const get = (r: string[], name: string) => (idx(name) >= 0 ? (r[idx(name)] ?? "").trim() : "");
  return rows.slice(1).map((r) => {
    const variety = get(r, "Variety");
    return SeedInput.parse({
      plant: get(r, "Plant"),
      plantType: get(r, "Plant Type"),
      variety: variety === "-" ? "" : variety,
      packetType: get(r, "Packet Type") || "Seed",
      supplier: get(r, "Supplier"),
      remainingQuantity: num(get(r, "Remaining Quantity")),
      initialQuantity: num(get(r, "Initial Quantity")),
      expirationDate: normalizeDate(get(r, "Expiration date")),
      purchaseDate: normalizeDate(get(r, "Purchase date")),
    });
  });
}

const esc = (v: string | number | null) => {
  const s = v === null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function seedsToCsv(seeds: SeedInput[]): string {
  const lines = [HEADERS.map(esc).join(",")];
  for (const s of seeds) {
    lines.push([
      s.plant, s.plantType, s.variety || "-", s.packetType, s.supplier,
      s.remainingQuantity, s.initialQuantity, formatDate(s.expirationDate), formatDate(s.purchaseDate),
    ].map((x) => esc(x as string | number | null)).join(","));
  }
  return lines.join("\n") + "\n";
}

export { seedKey };
