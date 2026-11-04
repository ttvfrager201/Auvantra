/** A deliberately narrow fast path. Business/app requests always retain tools. */
export function conversationalRequest(input: string) {
  const text = input
    .trim()
    .replace(/[.!?]+$/, "")
    .toLowerCase();
  return (
    /^(hey|hi|hello|good morning|good afternoon|good evening|thanks|thank you)( alex)?$/.test(
      text,
    ) ||
    /^(what can you do|how can you help|who are you|explain (my |the )?ai employees|what (is|are) (agentos|my ai employees))$/.test(
      text,
    )
  );
}
