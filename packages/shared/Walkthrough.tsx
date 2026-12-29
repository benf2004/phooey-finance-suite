import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  BookOpen,
  ChevronLeft,
  Landmark,
  Minus,
  X,
} from "lucide-react";
import { runShortcut, useSpotlight } from "./walkthrough-spotlight";
import type { WalkthroughRequest, WalkthroughState } from "./walkthrough-state";
import "./walkthrough.css";

export type { WalkthroughRequest, WalkthroughState } from "./walkthrough-state";

export type WalkthroughStep = {
  id: string;
  title: string;
  detail: string;
  target?: string;
  action?: { label: string; run: () => void };
  alternative?: { label: string; run: () => void; step: string };
  skipLabel?: string;
  onSkipStep?: () => void;
  resumeFrom?: string;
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
  goTo: (step: string) => void;
  previous?: string;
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
    steps.findIndex(
      (s) =>
        s.id === state?.step || (s.resumeFrom && s.resumeFrom === state?.step),
    ),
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
          goTo: (id) => change("progress", "active", id),
          previous: steps[index - 1]?.id,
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

export function WalkthroughGuide(props: GuideProps) {
  const guide = useContext(Context);
  const description = useId();
  if (!guide) return null;
  const { current, index, total, state } = guide;
  const { dialog, onlyFor, title, detail } = props;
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
  if (
    state.status !== "active" ||
    (onlyFor && ![onlyFor].flat().includes(current.id))
  )
    return null;
  if (!dialog)
    return createPortal(<Spotlight {...props} guide={guide} />, document.body);

  // Native dialogs sit in the browser's top layer. Keep help inside the form,
  // out of the way of its fields, validation messages and submit controls.
  return (
    <div
      role="region"
      className="web-tour web-tour-dialog"
      aria-label={guide.product + " walkthrough"}
    >
      <div className="web-tour-top">
        <div className="web-tour-position">
          Step {index + 1} of {total}
        </div>
        {index + 1 < total && (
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
      <div
        className="web-tour-copy"
        id={description}
        aria-live="polite"
        aria-atomic="true"
      >
        <strong>{title ?? current.title}</strong>
        <span>{detail ?? current.detail}</span>
      </div>
      {guide.failed && <ProgressError />}
    </div>
  );
}

function ProgressError() {
  return (
    <small role="status">
      Couldn’t save walkthrough progress. You can keep going.
    </small>
  );
}

function Spotlight({
  guide,
  title,
  detail,
  blocked,
}: GuideProps & { guide: Guide }) {
  const { current, previous, total, index } = guide;
  const [minimized, setMinimized] = useState(false);
  const description = useId();
  const disabled = blocked || current.blocked;
  const name = disabled ? "" : (current.target ?? current.id);
  const { ref, hint } = useSpotlight(name, current.id, description, minimized);

  useEffect(() => {
    function minimize(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !ref.current?.hidden &&
        !document.querySelector(
          'dialog[open], [role="listbox"], [role="menu"], .ph-select-popup',
        )
      ) {
        setMinimized(true);
      }
    }
    window.addEventListener("keydown", minimize);
    return () => window.removeEventListener("keydown", minimize);
  }, [ref]);

  const last = index + 1 === total;
  const alternative = disabled ? undefined : current.alternative;
  const target = hint.target;
  const instruction = detail ?? hint.detail ?? current.detail;
  const throughMore =
    target?.dataset.walkthrough === "nav-more" &&
    !instruction.startsWith("Open More");
  const shortcut =
    !disabled && hint.action && target
      ? {
          label: hint.typing ? "Done typing" : hint.action,
          run: () => runShortcut(target, !!hint.typing),
        }
      : undefined;
  const action = disabled ? undefined : (current.action ?? shortcut);
  const skipLabel = disabled ? undefined : current.skipLabel;
  const position = (
    <>
      Step {index + 1} of {total}
    </>
  );

  return (
    <div className="web-tour-layer" ref={ref} data-minimized={minimized}>
      <div className="web-tour-spotlight" aria-hidden="true" />
      <div
        className="web-tour web-tour-card"
        role="region"
        aria-label={guide.product + " walkthrough"}
        onMouseDown={(event) => {
          // Blurring an inline editor can move the card before click fires.
          if (hint.typing) event.preventDefault();
        }}
      >
        <div className="web-tour-content">
          {minimized ? (
            <button type="button" onClick={() => setMinimized(false)}>
              <BookOpen size={16} aria-hidden="true" /> Show walkthrough ·{" "}
              {position}
            </button>
          ) : (
            <>
              <div className="web-tour-top">
                <div className="web-tour-position">
                  <span aria-hidden="true">
                    {Array.from({ length: total }, (_, n) => (
                      <i key={n} data-on={n <= index} />
                    ))}
                  </span>
                  {position}
                </div>
                <button
                  type="button"
                  title="Minimize walkthrough"
                  aria-label="Minimize walkthrough"
                  onClick={() => setMinimized(true)}
                >
                  <Minus size={17} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="web-tour-end"
                  title="Skip walkthrough"
                  aria-label="Skip walkthrough"
                  onClick={guide.skip}
                >
                  Skip walkthrough <X size={15} aria-hidden="true" />
                </button>
              </div>
              <div
                className="web-tour-copy"
                id={description}
                aria-live="polite"
                aria-atomic="true"
              >
                <strong>{title ?? hint.title ?? current.title}</strong>
                <span>
                  {throughMore && "Open More for the full menu. "}
                  {instruction}
                </span>
              </div>
              {(alternative || action) && (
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
                  {alternative && (
                    <button
                      type="button"
                      className="web-tour-alternative"
                      onClick={() => {
                        guide.goTo(alternative.step);
                        alternative.run();
                      }}
                    >
                      <Landmark size={16} aria-hidden="true" />{" "}
                      {alternative.label}
                    </button>
                  )}
                </div>
              )}
              <div className="web-tour-footer">
                {previous && (
                  <button type="button" onClick={() => guide.goTo(previous)}>
                    <ChevronLeft aria-hidden="true" size={16} /> Back
                  </button>
                )}
                <button
                  type="button"
                  className={
                    !action && (current.canContinue || last)
                      ? "web-tour-primary"
                      : ""
                  }
                  onClick={() => {
                    guide.advance();
                    if (!disabled) current.onSkipStep?.();
                  }}
                >
                  {last
                    ? "Finish"
                    : current.canContinue
                      ? "Next"
                      : (skipLabel ?? "Skip step")}
                </button>
              </div>
              {guide.failed && <ProgressError />}
            </>
          )}
        </div>
      </div>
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
