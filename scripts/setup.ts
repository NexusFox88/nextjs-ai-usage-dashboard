import { readFile } from "node:fs/promises";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { db, login } from "../lib/db.ts";
import { record } from "../lib/ledger.ts";
const pool = db();
try {
  await pool.query(
    await readFile(new URL("schema.sql", import.meta.url), "utf8"),
  );
  if (process.env.AUTH_PROVIDER === "clerk") {
    console.log("Map your organization IDs to workspace.clerk_org.");
  } else {
    const options = login().options;
    await (await getMigrations(options)).runMigrations();
    if (process.env.SEED_DEMO === "1") {
      if (
        !["localhost", "127.0.0.1"].includes(
          new URL(process.env.BETTER_AUTH_URL!).hostname,
        ) ||
        !["localhost", "127.0.0.1"].includes(
          new URL(process.env.DATABASE_URL!).hostname,
        ) ||
        !process.env.DEMO_PASSWORD ||
        process.env.DEMO_PASSWORD.length < 14
      )
        throw Error(
          "Demo requires loopback, a dedicated database and a private password of at least 14 characters.",
        );
      const seed = betterAuth({
        ...options,
        emailAndPassword: { enabled: true, disableSignUp: false },
      });
      const email = "viewer@example.invalid";
      const existing = await pool.query(
        'select id from "user" where email=$1',
        [email],
      );
      const user =
        existing.rows[0] ??
        (
          await seed.api.signUpEmail({
            body: { email, password: process.env.DEMO_PASSWORD, name: "Sam" },
          })
        ).user;
      for (const [id, title, budget] of [
        ["studio", "Studio North", 350],
        ["paper", "Paper Supply", 180],
      ] as const) {
        await pool.query(
          "insert into workspace(id,title,budget) values ($1,$2,$3) on conflict do nothing",
          [id, title, budget],
        );
        await pool.query(
          "insert into membership(subject,tenant) values ($1,$2) on conflict do nothing",
          [user.id, id],
        );
        if (process.env.LOCAL_INFERENCE === "1") continue;
        for (let day = 1; day <= 14; day++)
          for (let i = 0; i < 9; i++) {
            const n =
              (id === "paper" ? 1 : 2) *
              (day === 11 ? 4 : 1) *
              (1 + ((day * 7 + i * 11) % 9));
            await record(pool, id, {
              id: "evt-" + day + "-" + i,
              day: "2026-06-" + String(day).padStart(2, "0"),
              model: ["Swift", "Atlas", "Forge"][i % 3],
              keyLabel: ["web", "chat", "worker"][Math.floor(i / 3)],
              input: n * 31200,
              output: n * 7300,
            });
          }
      }
      console.log(
        "Ready. Sign in as viewer@example.invalid with your local demo password.",
      );
    }
  }
} finally {
  await pool.end();
}
