import Console, { ClerkConsole } from "./console";
export default function Page() {
  return process.env.AUTH_PROVIDER === "clerk" ? <ClerkConsole /> : <Console />;
}
