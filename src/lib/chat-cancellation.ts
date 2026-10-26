type Identity = {
  orgId: string;
  userId: string;
  conversationId: string;
  requestId: string;
};
type Turn = {
  controller: AbortController;
  finished: Promise<void>;
  finish: () => void;
  expires: number;
};
const runtime = globalThis as typeof globalThis & {
  agentosChatTurns?: Map<string, Turn>;
};
const turns = (runtime.agentosChatTurns ??= new Map<string, Turn>());
const key = (identity: Identity) =>
  JSON.stringify([
    identity.orgId,
    identity.userId,
    identity.conversationId,
    identity.requestId,
  ]);
function entry(identity: Identity) {
  for (const [id, turn] of turns)
    if (turn.expires < Date.now()) turns.delete(id);
  const id = key(identity);
  let turn = turns.get(id);
  if (!turn) {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    turn = {
      controller: new AbortController(),
      finished,
      finish,
      expires: Date.now() + 120000,
    };
    turns.set(id, turn);
  }
  return { id, turn };
}
export function registerChatTurn(identity: Identity) {
  const { id, turn } = entry(identity);
  return {
    signal: turn.controller.signal,
    release() {
      turn.finish();
      if (!turn.controller.signal.aborted && turns.get(id) === turn)
        turns.delete(id);
    },
  };
}
export function cancelChatTurn(identity: Identity) {
  const existing = turns.get(key(identity));
  const { turn } = entry(identity);
  turn.controller.abort(new DOMException("Response stopped.", "AbortError"));
  return existing?.finished;
}
