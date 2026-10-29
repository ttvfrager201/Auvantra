import { AppError } from "../security";
/** Bound allocation while receiving requests, not after buffering the whole body. */
export async function readWorkflowBody(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new AppError("A request body is required.", 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.length;
    if (length > limit) {
      await reader.cancel();
      throw new AppError("Request too large.", 413);
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AppError("Invalid request encoding.", 400);
  }
}
