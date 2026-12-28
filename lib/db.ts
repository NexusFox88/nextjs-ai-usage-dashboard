import { revoke } from "./embed.ts";
import { Pool } from "pg";
import { betterAuth } from "better-auth";
export function db() {
  if (!process.env.DATABASE_URL)
    throw Error("Set DATABASE_URL for the dedicated dashboard database");
  return (pool ??= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    statement_timeout: 8000,
    connectionTimeoutMillis: 5000,
  }));
}
let pool: Pool | undefined;
function init() {
  if (
    !process.env.BETTER_AUTH_SECRET ||
    process.env.BETTER_AUTH_SECRET.length < 32 ||
    !process.env.BETTER_AUTH_URL
  )
    throw Error("Set a private auth secret and the app origin");
  return betterAuth({
    database: db(),
    databaseHooks: {
      session: {
        delete: {
          before: async (session) => {
            await revoke("better:" + session.id);
          },
        },
      },
    },
    baseURL: process.env.BETTER_AUTH_URL,
    secret: process.env.BETTER_AUTH_SECRET,
    emailAndPassword: { enabled: true, disableSignUp: true },
    session: { cookieCache: { enabled: false } },
  });
}
let instance: ReturnType<typeof init> | undefined;
export function login() {
  return (instance ??= init());
}
