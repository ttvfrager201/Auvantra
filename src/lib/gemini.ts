import "server-only";
import { GoogleGenAI } from "@google/genai";
import { AppError } from "./security";
let client: GoogleGenAI | undefined;
export function geminiConfig() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim();
  if (!apiKey)
    throw new AppError(
      "Gemini API key is missing. Ask your administrator to configure it.",
      503,
    );
  if (
    !model ||
    ![
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-3.1-flash-lite",
    ].includes(model)
  )
    throw new AppError(
      "Configure GEMINI_MODEL with gemini-3.1-flash-lite (or an accessible gemini-2.5-flash / gemini-2.5-flash-lite). No fallback model is used.",
      503,
    );
  client ??= new GoogleGenAI({ apiKey, vertexai: false });
  return { client, model };
}
export { geminiError } from "./gemini-error";
