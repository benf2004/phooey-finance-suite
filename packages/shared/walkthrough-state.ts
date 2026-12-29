export type WalkthroughState = {
  status: "manual" | "active" | "resume" | "paused" | "skipped" | "completed";
  step: string | null;
  revision: number;
};

export type WalkthroughRequest =
  | { action: "visit" }
  | { action: "start" | "progress"; step: string; revision: number }
  | { action: "resume" | "dismiss" | "skip" | "finish"; revision: number };

// Serialize optimistic changes, but never use a conflict's newer revision to
// retry actions already queued by a stale tab. The next explicit action can
// start from the server's state once it has been shown to the user.
export function createWalkthroughQueue(initial: WalkthroughState) {
  let pending = Promise.resolve(initial);
  let generation = 0;
  return (
    request: (input: WalkthroughRequest) => Promise<WalkthroughState>,
    action: Exclude<WalkthroughRequest["action"], "visit">,
    step: string,
    status: WalkthroughState["status"],
  ) => {
    const batch = generation;
    const previous = pending;
    const write = previous.then(async (state) => {
      if (batch !== generation) return state;
      const { revision } = state;
      const result = await request(
        action === "start" || action === "progress"
          ? { action, step, revision }
          : { action, revision },
      );
      const read = action === "resume" || action === "dismiss";
      if (
        result.status !== status ||
        result.revision !== revision + (read ? 0 : 1)
      )
        generation++;
      return result;
    });
    pending = write.catch(() => previous);
    return write;
  };
}
