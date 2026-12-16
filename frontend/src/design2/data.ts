export class Unauthorized extends Error {}
export async function api<T = void>(
  path: string,
  method = "GET",
  body?: object,
): Promise<T> {
  const r = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => null);
  if (r.status === 401)
    throw new Unauthorized(data?.detail || "Incorrect password");
  if (!r.ok) throw Error(data?.detail || `Server error (${r.status})`);
  if (
    (path === "state" ||
      (method === "POST" && ["jobs", "schedules"].includes(path))) &&
    !data
  )
    throw Error("No response from the server");
  return data;
}
export const message = (e: unknown) =>
  e instanceof TypeError || e instanceof DOMException
    ? "Check your connection to the server"
    : e instanceof Error
      ? e.message
      : "Something went wrong";
