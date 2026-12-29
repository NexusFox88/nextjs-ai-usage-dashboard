"use client";
import { useEffect, useState, useRef } from "react";
export function LocalInference({
  workspace,
  reload,
}: {
  workspace: string;
  reload: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [message, set] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  return (
    <section className="local-model">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (controller.current) return;
          const prompt = new FormData(e.currentTarget).get("prompt");
          const c = (controller.current = new AbortController());
          setPending(true);
          set("");
          try {
            const res = await fetch("/api/inference", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                workspace,
                prompt,
                id: crypto.randomUUID(),
              }),
              signal: c.signal,
            });
            if (!res.ok) throw Error();
            const value = await res.json();
            if (!c.signal.aborted) set(value.answer || "Request recorded.");
          } catch {
            if (!c.signal.aborted)
              set(
                "No confirmed response. Check Ollama and the request log before retrying.",
              );
          } finally {
            if (!c.signal.aborted) {
              controller.current = null;
              setPending(false);
              reload();
            }
          }
        }}
      >
        <label htmlFor="prompt">
          Local inference <small>Qwen 3 · 4B · $0 provider fee</small>
        </label>
        <div className="row">
          <input
            id="prompt"
            name="prompt"
            maxLength={600}
            required
            defaultValue="Name three cities in Japan."
          />
          <button disabled={pending} className="primary">
            {pending ? "Generating…" : "Run model"}
          </button>
        </div>
      </form>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
