import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowRight, BookOpen } from "lucide-react";
import type { WalkthroughRequest, WalkthroughState } from "./walkthrough-state";
import "./walkthrough.css";

export type { WalkthroughRequest, WalkthroughState } from "./walkthrough-state";

export type WalkthroughStep = {
  id: string;
  title: string;
  detail: string;
  target?: string;
  action?: { label: string; run: () => void };
  canContinue?: boolean;
  blocked?: boolean;
};

type Guide = {
  product: string;
  state: WalkthroughState;
  current: WalkthroughStep;
  index: number;
  total: number;
  failed: boolean;
  start: () => void;
  resume: () => void;
  dismiss: () => void;
  skip: () => void;
  advance: () => void;
};
const Context = createContext<Guide | null>(null);
const manual: WalkthroughState = { status: "manual", step: null, revision: 0 };

type Send = (input: WalkthroughRequest) => Promise<WalkthroughState>;

export function WalkthroughProvider({
  children,
  product,
  enabled = true,
  steps,
  request,
}: {
  children: ReactNode;
  product: string;
  enabled?: boolean;
  steps: WalkthroughStep[];
  request: Send;
}) {
  const [state, setState] = useState<WalkthroughState | null>(null);
  const [failed, setFailed] = useState(false);
  // Share one visit through StrictMode's repeated effects. A second visit could
  // otherwise consume the one-time reminder before the first step is shown.
  const visit = useRef<Promise<WalkthroughState> | null>(null);
  const pending = useRef(Promise.resolve(0));
  useEffect(() => {
    if (!enabled || state !== null) return;
    let live = true;
    visit.current ??= request({ action: "visit" });
    pending.current = visit.current
      .then((result) => {
        if (live) setState(result);
        return result.revision;
      })
      .catch(() => {
        if (live) {
          setState(manual);
          setFailed(true);
        }
        return 0;
      });
    return () => {
      live = false;
    };
  }, [enabled, request, state]);

  const index = Math.max(
    0,
    steps.findIndex((s) => s.id === state?.step),
  );
  const current = steps[index];
  const next = steps[index + 1];

  // Update immediately, but serialize progress so Save followed by Skip never
  // arrives out of order. Form submission never waits on guide persistence.
  function change(
    action: Exclude<WalkthroughRequest["action"], "visit">,
    status: WalkthroughState["status"],
    step = current.id,
  ) {
    setState({ status, step, revision: state?.revision ?? 0 });
    const write = pending.current
      .then(async (revision) => {
        const result = await request(
          action === "start" || action === "progress"
            ? { action, step, revision }
            : { action, revision },
        );
        if (pending.current === write) {
          setFailed(false);
          setState(result);
        }
        return result.revision;
      })
      .catch(() => {
        setFailed(true);
        return state?.revision ?? 0;
      });
    pending.current = write;
  }
  const value: Guide | null =
    enabled && state && current
      ? {
          product,
          state,
          current,
          index,
          total: steps.length,
          failed,
          start: () => change("start", "active", steps[0].id),
          resume: () => change("resume", "active"),
          dismiss: () => change("dismiss", "paused"),
          skip: () => change("skip", "skipped"),
          advance: () =>
            next
              ? change("progress", "active", next.id)
              : change("finish", "completed"),
        }
      : null;
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWalkthrough() {
  const guide = useContext(Context);
  const step = guide?.state.status === "active" ? guide.current.id : null;
  // An editor can still finish a save after someone has left the walkthrough.
  const latest = useRef(guide);
  useLayoutEffect(() => {
    latest.current = guide;
    return () => {
      latest.current = null;
    };
  }, [guide]);
  return {
    step,
    complete(id: string) {
      const active = latest.current;
      if (active?.state.status === "active" && active.current.id === id)
        active.advance();
    },
  };
}

type GuideProps = {
  dialog?: boolean;
  onlyFor?: string | string[];
  title?: string;
  detail?: string;
  blocked?: boolean;
};

export function WalkthroughGuide({
  dialog,
  onlyFor,
  title,
  detail,
  blocked,
}: GuideProps) {
  const guide = useContext(Context);
  const ref = useRef<HTMLDivElement>(null);
  const active = guide?.state.status === "active";
  const step = active ? guide.current.id : null;
  useEffect(() => {
    if (
      !dialog &&
      step &&
      ref.current &&
      !document.querySelector("dialog[open]")
    ) {
      const top = ref.current.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight)
        ref.current.scrollIntoView({ block: "start" });
    }
  }, [dialog, step]);
  if (!guide) return null;
  const { current, index, total, state } = guide;
  if (state.status === "resume" && !dialog)
    return (
      <div
        role="region"
        className="web-tour web-tour-resume"
        aria-label="Resume walkthrough"
      >
        <div className="web-tour-copy">
          <strong>Continue setting up {guide.product}?</strong>
          <span>
            Next up,{" "}
            {current.title.charAt(0).toLowerCase() + current.title.slice(1)}.
          </span>
        </div>
        <div className="web-tour-actions">
          <button
            type="button"
            className="web-tour-primary"
            onClick={guide.resume}
          >
            Continue setup
          </button>
          <button type="button" onClick={guide.dismiss}>
            Maybe later
          </button>
        </div>
      </div>
    );
  if (!active || (onlyFor && ![onlyFor].flat().includes(current.id)))
    return null;
  const last = index + 1 === total;
  const action = blocked || current.blocked ? undefined : current.action;
  const target = current.target ?? current.id;
  return (
    <div
      role="region"
      ref={ref}
      className="web-tour"
      aria-label={guide.product + " walkthrough"}
    >
      {!dialog &&
        !blocked &&
        !current.blocked &&
        /^[a-z0-9-]+$/.test(target) && (
          <style media="screen">{`
        [data-walkthrough="${target}"]:not(:disabled):not(:focus-visible) {
          outline: 2px solid var(--suite-brand);
          outline-offset: 3px;
          box-shadow: 0 0 0 6px color-mix(in srgb, var(--suite-brand) 14%, transparent);
        }`}</style>
        )}
      <div className="web-tour-top">
        <div className="web-tour-position">
          {!dialog && (
            <span aria-hidden="true">
              {Array.from({ length: total }, (_, n) => (
                <i key={n} data-on={n <= index} />
              ))}
            </span>
          )}
          Step {index + 1} of {total}
        </div>
        {dialog && !last && (
          <button
            type="button"
            className="web-tour-skip"
            onClick={guide.advance}
          >
            Skip step
          </button>
        )}
        <button type="button" className="web-tour-skip" onClick={guide.skip}>
          Skip walkthrough
        </button>
      </div>
      <div className="web-tour-body">
        <div className="web-tour-copy" aria-live="polite" aria-atomic="true">
          <strong>{title ?? current.title}</strong>
          <span>{detail ?? current.detail}</span>
        </div>
        {!dialog && (
          <div className="web-tour-actions">
            {action && (
              <button
                type="button"
                className="web-tour-primary"
                onClick={action.run}
              >
                {action.label}
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className={
                !action && (current.canContinue || last)
                  ? "web-tour-primary"
                  : ""
              }
              onClick={guide.advance}
            >
              {last ? "Finish" : current.canContinue ? "Next" : "Skip step"}
            </button>
          </div>
        )}
      </div>
      {guide.failed && (
        <small role="status">
          Couldn’t save walkthrough progress. You can keep going.
        </small>
      )}
    </div>
  );
}

export function WalkthroughSettings() {
  const guide = useContext(Context);
  if (!guide) return null;
  const { status } = guide.state;
  const resume = status === "resume" || status === "paused";
  return (
    <div className="web-tour-settings">
      <div>
        <strong>
          <BookOpen size={17} aria-hidden="true" />
          {guide.product} walkthrough
        </strong>
        <span>
          {guide.failed
            ? "Couldn’t sync progress. You can still explore the steps."
            : status === "active"
              ? "Your walkthrough is in progress."
              : "Learn the essentials using your own data."}
        </span>
      </div>
      {status !== "active" && (
        <button type="button" onClick={resume ? guide.resume : guide.start}>
          {resume
            ? "Resume walkthrough"
            : status === "manual"
              ? "Start walkthrough"
              : "Replay walkthrough"}
        </button>
      )}
    </div>
  );
}
