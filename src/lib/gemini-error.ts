import { AppError } from "./security";
export function geminiError(error: unknown) {
  if (error instanceof AppError) return error;
  const status =
    typeof error === "object" && error
      ? (error as { status?: number }).status
      : undefined;
  if (status === 404)
    return new AppError(
      "The configured Gemini model is unavailable for this API key. Ask your administrator to update GEMINI_MODEL.",
      503,
    );
  if (status === 401 || status === 403)
    return new AppError(
      "Gemini rejected access. Ask your administrator to check the API key and project permissions.",
      503,
    );
  if (status === 400)
    return new AppError(
      "Gemini rejected the request configuration. Ask your administrator to check the selected model's settings.",
      502,
    );
  if (status === 429)
    return new AppError(
      "Gemini's quota or rate limit was reached. Retry later, or ask your administrator to check the project quota and configured fallback keys/models.",
      429,
    );
  if (status === 503)
    return new AppError(
      "Gemini is experiencing high demand. Please retry shortly.",
      503,
    );
  if (
    error instanceof Error &&
    /abort|timeout/i.test(error.name + error.message)
  )
    return new AppError("The response timed out. Please retry.", 504);
  return new AppError(
    "Gemini could not finish this response. Please retry.",
    502,
  );
}
