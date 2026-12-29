"use client";
import { useState, useEffect, useRef } from "react";
import {
  useAuth,
  SignIn,
  UserButton,
  OrganizationSwitcher,
} from "@clerk/nextjs";
import type { QueryResult } from "@flash_board/client/viewer";
import { ResultChart } from "@flash_board/react/chart";
import { LocalInference } from "../components/local-inference";
import { Picker, Trend } from "../components/dashboard-parts";
import { Breakdown } from "../components/breakdown";
import { analyze, csv } from "../lib/metrics";
import type { Event } from "../lib/ledger";
type Org = { id: string; title: string; budget: number };
type Data = {
  inference?: boolean;
  chart?: QueryResult;
  url?: string;
  options: Org[];
  current: Org;
  events: Event[];
};
const usd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD" });
const number = (v: number) => v.toLocaleString("en-US");
export function ClerkConsole() {
  const { isLoaded, isSignedIn, orgId, userId } = useAuth();
  if (!isLoaded) return <p>Loading…</p>;
  if (!isSignedIn) return <SignIn routing="hash" />;
  return (
    <>
      <aside>
        <OrganizationSwitcher hidePersonal />
        <UserButton />
      </aside>
      {orgId ? (
        <Console clerk key={userId + ":" + orgId} />
      ) : (
        <p>Choose an organization.</p>
      )}
    </>
  );
}
export default function Console({ clerk = false }: { clerk?: boolean }) {
  const [data, set] = useState<Data | null>(null),
    [status, state] = useState("Loading…"),
    [error, fail] = useState(false);
  const seq = useRef(0);
  async function load(id = "", switchingView = false) {
    const n = ++seq.current;
    if (!switchingView) set(null);
    state("Loading…");
    const query = new URLSearchParams();
    if (id) query.set("workspace", id);
    if (new URLSearchParams(location.search).get("view") === "chart")
      query.set("view", "chart");
    try {
      const r = await fetch("/api/report" + (query.size ? "?" + query : ""), {
        cache: "no-store",
        method: "POST",
      });
      const x = await r.json();
      if (n !== seq.current) return;
      if (!r.ok) {
        set(null);
        state(
          r.status === 401 && !clerk
            ? "Sign in"
            : r.status === 403
              ? "Access removed"
              : "Report unavailable",
        );
        return;
      }
      set(x);
      state("");
    } catch {
      if (n === seq.current) {
        set(null);
        state("Report unavailable");
      }
    }
  }
  useEffect(() => {
    // Issuing a viewer changes the active grant. Skip a discarded mount
    // (including React Strict Mode's effect replay) before sending the POST.
    const mount = seq.current;
    queueMicrotask(() => {
      if (mount === seq.current) void load();
    });
    return () => {
      seq.current++;
    };
  }, []);
  async function signIn(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    fail(false);
    const credentials = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const r = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credentials),
      });
      if (r.ok) {
        await load();
        return;
      }
    } catch {}
    fail(true);
  }
  if (status === "Sign in")
    return (
      <main className="login">
        <form onSubmit={signIn}>
          <b>Northstar</b>
          <h1>Sign in to usage</h1>
          <label>
            Email
            <input required type="email" name="email" autoComplete="username" />
          </label>
          <label>
            Password
            <input
              required
              type="password"
              name="password"
              autoComplete="current-password"
            />
          </label>
          {error && <p role="alert">Sign-in failed</p>}
          <button className="primary">Sign in</button>
        </form>
      </main>
    );
  return (
    <>
      <header>
        <b>Northstar</b>
        {data && !clerk && (
          <select
            aria-label="Workspace"
            value={data.current.id}
            onChange={(e) => load(e.target.value)}
          >
            {data.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.title}
              </option>
            ))}
          </select>
        )}
        <div className="right" />
        {!clerk && (
          <button
            onClick={async () => {
              seq.current++;
              set(null);
              state("Signing out…");
              try {
                const r = await fetch("/api/auth/sign-out", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                });
                state(r.ok ? "Sign in" : "Sign-out failed");
              } catch {
                state("Sign-out failed");
              }
            }}
          >
            Sign out
          </button>
        )}
      </header>
      {data ? (
        <Dashboard
          key={data.current.id}
          data={data}
          switching={status === "Loading…"}
          reload={(switchingView) => load(data.current.id, switchingView)}
        />
      ) : (
        <main role="status">
          {status}{" "}
          {status !== "Loading…" && status !== "Signing out…" && (
            <button onClick={() => load()}>Reload</button>
          )}
        </main>
      )}
    </>
  );
}
function Dashboard({
  data,
  switching,
  reload,
}: {
  data: Data;
  switching: boolean;
  reload: (switchingView?: boolean) => void;
}) {
  const [model, select] = useState("All"),
    [key, pick] = useState("All"),
    [limit, show] = useState(8);
  const { events, current } = data;
  const { spend, used, days, values, spikes, input, output, rows, models } =
    analyze(events, model, key);
  const tokenDays = new Map<string, number>();
  if (data.inference)
    for (const row of rows)
      tokenDays.set(
        row.day,
        (tokenDays.get(row.day) ?? 0) + row.input + row.output,
      );
  function download() {
    const url = URL.createObjectURL(
      new Blob([csv(rows)], { type: "text/csv" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "usage.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <main>
      <div className="row">
        <div>
          <h1>AI usage</h1>
          <p>
            {current.title} ·{" "}
            {days.length
              ? (days.length > 1 ? days[0] + " – " : "") + days.at(-1) + " UTC"
              : "No requests yet"}
          </p>
        </div>
        <button onClick={() => reload()}>Refresh</button>
        <button className="primary" disabled={!rows.length} onClick={download}>
          Export CSV
        </button>
      </div>
      {data.inference && (
        <LocalInference
          workspace={current.id}
          reload={() => {
            select("All");
            pick("All");
            reload(true);
          }}
        />
      )}
      <div className="row filters">
        <Picker
          label="Model"
          values={["All", ...new Set(events.map((e) => e.model))]}
          selected={model}
          onPick={select}
        />
        <label>
          Key{" "}
          <select
            aria-label="API key label"
            value={key}
            onChange={(e) => pick(e.target.value)}
          >
            {["All", ...new Set(events.map((e) => e.keyLabel))].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="stats">
        <section>
          <span>Estimated cost</span>
          <strong data-testid="spend">{usd(spend)}</strong>
          <small>
            {number(rows.length)} {rows.length === 1 ? "request" : "requests"}
          </small>
        </section>
        <section>
          <span>Tokens</span>
          <strong>{number(input + output)}</strong>
          <small>
            {number(input)} in · {number(output)} out
          </small>
        </section>
        <section>
          <span>Workspace budget</span>
          <strong>{((100 * used) / current.budget).toFixed(1)}%</strong>
          <small>
            {usd(used)} of {usd(current.budget)} · all models
          </small>
          <progress
            aria-label="Budget consumed"
            max={current.budget}
            value={used}
          />
        </section>
      </div>
      <div className="charts">
        <Trend
          key={JSON.stringify([model, key, days.at(-1)])}
          tokens={data.inference}
          title={data.inference ? "Daily tokens" : "Daily cost"}
          labels={days.map((d) => d.slice(5))}
          values={
            data.inference ? days.map((day) => tokenDays.get(day) ?? 0) : values
          }
        />
        {data.inference ? (
          <Breakdown
            title="Token mix"
            rows={
              rows.length
                ? [
                    { name: "Input", value: input },
                    { name: "Output", value: output },
                  ]
                : []
            }
          />
        ) : (
          <Breakdown title="Cost by model" rows={models} unit="$" />
        )}
      </div>
      {spikes.length > 0 && (
        <p className="callout">
          <b>Cost spike</b> {spikes.join(", ")} · More than twice the average of
          the preceding three recorded days.
        </p>
      )}
      {(data.url || data.chart) && (
        <>
          <div className="row token-view">
            <h2>Workspace tokens · all requests</h2>
            <button
              disabled={switching}
              onClick={() => {
                const url = new URL(location.href);
                if (data.chart) url.searchParams.delete("view");
                else url.searchParams.set("view", "chart");
                history.replaceState(history.state, "", url);
                reload(true);
              }}
            >
              {switching
                ? "Loading…"
                : data.chart
                  ? "Show dashboard"
                  : "Show single chart"}
            </button>
          </div>
          {data.chart ? (
            <>
              <p aria-live="polite">
                {model === "All"
                  ? "Select a bar to filter costs and requests."
                  : "Showing costs and requests for " +
                    model +
                    ". Select its bar again to clear."}
              </p>
              <ResultChart
                onSelect={(_, value) => {
                  if (typeof value === "string")
                    select(model === value ? "All" : value);
                }}
                type="bar"
                title="Output tokens by model"
                x="model"
                y="tokens"
                data={data.chart}
              />
            </>
          ) : (
            <div className="token-embed">
              <iframe
                referrerPolicy="no-referrer"
                title="Workspace tokens"
                src={data.url}
              />
            </div>
          )}
        </>
      )}
      <h2>Requests</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {[
                "Request",
                "Day",
                "Model",
                "Key",
                "Input",
                "Output",
                "Est. cost",
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((e) => (
              <tr key={e.id}>
                <td title={e.id}>{data.inference ? e.id.slice(0, 8) : e.id}</td>
                <td>{e.day}</td>
                <td>{e.model}</td>
                <td>{e.keyLabel}</td>
                <td>{number(e.input)}</td>
                <td>{number(e.output)}</td>
                <td>{usd(e.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limit < rows.length && (
        <button onClick={() => show(limit + 20)}>Show more</button>
      )}
      <p>
        {data.inference
          ? "Local inference has no provider fee. Hardware and electricity are excluded. Export CSV for full request IDs."
          : "USD estimates use sample input and output rates. Provider invoices may differ. The budget covers the whole workspace history."}
      </p>
    </main>
  );
}
