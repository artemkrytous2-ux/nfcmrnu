/**
 * Safe diagnostics for KASSA Web Push — never log phone/name/comment/endpoint full URL.
 */

type Level = "info" | "error";

export function logKassaPush(
  stage: string,
  fields: Record<string, string | number | boolean | undefined | null> = {},
  level: Level = "info",
) {
  const payload: Record<string, string | number | boolean> = { stage };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    payload[key] = value;
  }
  if (level === "error") {
    console.error("[kassa-push]", payload);
    return;
  }
  console.info("[kassa-push]", payload);
}

export function shortId(value: string) {
  const clean = value.replace(/-/g, "").trim().toLowerCase();
  return clean.slice(0, 8) || "—";
}

export function pushEndpointHost(endpoint: string) {
  try {
    return new URL(endpoint).host.slice(0, 80);
  } catch {
    return "invalid";
  }
}
