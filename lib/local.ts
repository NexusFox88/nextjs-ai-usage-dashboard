// This endpoint only appears in an explicitly enabled local Better Auth demo.
export function localInference() {
  const origin = process.env.BETTER_AUTH_URL;
  return (
    process.env.LOCAL_INFERENCE === "1" &&
    process.env.AUTH_PROVIDER !== "clerk" &&
    !!origin &&
    /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
  );
}
