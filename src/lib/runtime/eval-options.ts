export function evalOptions(args: string[]) {
  if (
    args.length !== 3 ||
    args[0] !== "--authorize-live-model" ||
    args[1] !== "--cap-micros" ||
    !args[2] ||
    [...args[2]].some((c) => c < "0" || c > "9")
  )
    throw new Error(
      "Explicit --authorize-live-model --cap-micros INTEGER required",
    );
  const cap = Number(args[2]);
  if (!Number.isSafeInteger(cap) || cap <= 0)
    throw new Error("Positive hard spending cap required");
  return cap;
}
