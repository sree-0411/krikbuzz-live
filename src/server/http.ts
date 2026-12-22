// Small helpers so every API route answers errors in the same shape: { error: "..." }
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return Response.json(data, { status, headers });
}

// Wraps a route so thrown ApiErrors become clean JSON responses
// and unexpected crashes become a safe 500 (details stay in the server log).
export function handle(fn: () => Promise<Response>): Promise<Response> {
  return fn().catch((err: unknown) => {
    if (err instanceof ApiError) return json({ error: err.message }, err.status, err.headers);
    console.error(err);
    return json({ error: "Something went wrong on our side" }, 500);
  });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw new ApiError(400, "Request body must be valid JSON");
}
