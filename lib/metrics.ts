import { meter } from "../components/meter.ts";
import { rates, type Event } from "./ledger.ts";

export function analyze(events: Event[], selection: string, key: string) {
  const unique = new Map<string, Event>();
  for (const item of events) {
    if (unique.has(item.id) && unique.get(item.id)!.keyLabel !== item.keyLabel)
      throw Error("Conflicting key");
    unique.set(item.id, item);
  }
  const all = meter(events, rates).map((r) => ({
    ...r,
    keyLabel: unique.get(r.id)!.keyLabel,
  }));
  const rows = all.filter(
    (e) =>
      (selection === "All" || e.model === selection) &&
      (key === "All" || e.keyLabel === key),
  );
  const sum = (a: typeof rows) =>
    a.reduce((s, r) => s + Math.round(r.cost * 1e6), 0) / 1e6;
  const days = [...new Set(all.map((r) => r.day))].sort();
  const values = days.map((d) => sum(rows.filter((r) => r.day === d)));
  const spikes = days.filter(
    (d, i) =>
      i >= 3 &&
      values[i] > 0 &&
      values[i] > (2 * (values[i - 1] + values[i - 2] + values[i - 3])) / 3,
  );
  return {
    rows,
    days,
    values,
    spikes,
    spend: sum(rows),
    used: sum(all),
    input: rows.reduce((n, r) => n + r.input, 0),
    output: rows.reduce((n, r) => n + r.output, 0),
    models: [...new Set(rows.map((r) => r.model))].map((name) => ({
      name,
      value: sum(rows.filter((r) => r.model === name)),
    })),
  };
}
export function csv(rows: ReturnType<typeof analyze>["rows"]) {
  const cell = (v: string | number) => {
    const s = String(v);
    return (
      '"' + (/^[\s=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"'
    );
  };
  return [
    "request_id,day,model,key_label,input_tokens,output_tokens,estimated_usd",
    ...rows.map((r) =>
      [r.id, r.day, r.model, r.keyLabel, r.input, r.output, r.cost.toFixed(6)]
        .map(cell)
        .join(","),
    ),
  ].join("\r\n");
}
