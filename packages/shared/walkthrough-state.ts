export type WalkthroughState = {
  status: "manual" | "active" | "resume" | "paused" | "skipped" | "completed";
  step: string | null;
  revision: number;
};

export type WalkthroughRequest =
  | { action: "visit" }
  | { action: "start" | "progress"; step: string; revision: number }
  | { action: "resume" | "dismiss" | "skip" | "finish"; revision: number };
