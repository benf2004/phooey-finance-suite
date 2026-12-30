import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Bell, BellOff, ChartColumn, Mail, Monitor } from "lucide-react";
import { request } from "../api";
import { reminders, topics, type Reminder, type Topic } from "../reminders";
import { describeError } from "./format";
import { useBudget } from "./workspace";

type Delivery = {
  available: boolean;
  topics: Topic[];
  weeklyDigest: boolean;
  emailRevision?: string;
  events: Reminder[];
};
const unavailable: Delivery = {
  available: false,
  topics: [],
  weeklyDigest: false,
  events: [],
};

function storedList<T extends string>(key: string): T[] {
  try {
    const values = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(values) ? values : [];
  } catch {
    return [];
  }
}

export function openReminders(demo: boolean, household: string) {
  const hash = demo
    ? "#demo/notifications"
    : "#notifications?household=" + encodeURIComponent(household);
  if (location.hash === hash) {
    // Settings tabs can change without navigation after opening an email.
    window.dispatchEvent(new Event("budget-show-reminders"));
    window.scrollTo(0, 0);
  } else location.hash = hash;
}

// The app and the settings panel share a single list and polling loop. Changing
// an in-app switch immediately changes what can trigger a browser alert.
function useReminders() {
  const { household, session, data, today, demo, refresh } = useBudget();
  const key = "budget-notifications:" + household.id + ":" + session.userId;
  const [enabled, setEnabled] = useState(
    () => localStorage.getItem(key) === "on",
  );
  const [hidden, setHidden] = useState(() => storedList<Topic>(key + "-hide"));
  const seenKey = key + "-seen";
  const [seen, setSeen] = useState(() => new Set(storedList(seenKey)));
  const [browserMessage, browserStatus] = useState("");
  const [panel, showPanel] = useState(false);
  const [prefs, update] = useState<Delivery | undefined>(
    demo ? unavailable : undefined,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [version, reload] = useState(0);
  const current = useRef(0);
  const active =
    panel ||
    enabled ||
    !hidden.includes("household") ||
    !hidden.includes("invitations");

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === seenKey)
        setSeen(new Set(storedList(seenKey)));
      if (!event.key || event.key === key || event.key === key + "-hide") {
        setEnabled(localStorage.getItem(key) === "on");
        setHidden(storedList<Topic>(key + "-hide"));
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, seenKey]);

  useEffect(() => {
    if (demo || !active) return;
    // Invitations and member changes don't advance the ledger revision.
    const check = () => reload((n) => n + 1);
    window.addEventListener("focus", check);
    window.addEventListener("budget-household-update", check);
    const timer =
      panel || enabled
        ? setInterval(() => {
            if (document.hidden && !enabled) return;
            check();
            if (!document.querySelector("dialog[open]")) void refresh();
          }, 5 * 60_000)
        : undefined;
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("budget-household-update", check);
    };
  }, [demo, active, enabled, panel, refresh]);

  useEffect(() => {
    if (demo || !active || saving.current) return;
    const id = ++current.current;
    request<Delivery>(household.id, "/notifications")
      .then((v) => {
        if (id !== current.current) return;
        update(v);
        setError("");
      })
      .catch((e) => {
        if (id === current.current) setError(describeError(e));
      });
    return () => {
      current.current++;
    };
  }, [demo, active, household.id, version]);

  const due = useMemo(() => reminders(data, today), [data, today]);
  const list = useMemo(
    () =>
      [...due, ...(prefs?.events ?? [])].filter(
        (item) => !hidden.includes(item.topic),
      ),
    [due, prefs, hidden],
  );

  const unread = list.filter((item) => !seen.has(item.id)).length;
  useEffect(() => {
    if (!panel || !unread) return;
    function markSeen() {
      if (document.hidden) return;
      // Keep active reminders plus a bounded history for temporarily hidden topics.
      const visible = new Set(list.map((item) => item.id));
      const history = storedList(seenKey).filter((id) => !visible.has(id));
      const next = [...history.slice(-1000), ...visible];
      setSeen(new Set(next));
      try {
        localStorage.setItem(seenKey, JSON.stringify(next));
      } catch {
        // Keep the current session up to date even when storage is full.
      }
    }
    if (!document.hidden) return markSeen();
    document.addEventListener("visibilitychange", markSeen);
    return () => document.removeEventListener("visibilitychange", markSeen);
  }, [panel, unread, list, seenKey]);

  function changeBrowser(next: boolean, message = "") {
    localStorage.setItem(key, next ? "on" : "off");
    setEnabled(next);
    browserStatus(message);
  }
  async function toggleBrowser() {
    if (enabled) return changeBrowser(false);
    try {
      if (typeof Notification === "undefined")
        return browserStatus("This browser doesn’t support alerts.");
      if ((await Notification.requestPermission()) !== "granted")
        return browserStatus("Allow notifications in your browser settings.");
      changeBrowser(true);
    } catch {
      browserStatus("This browser couldn’t enable alerts.");
    }
  }
  useEffect(() => {
    if (!enabled || (!prefs && !error)) return;
    if (
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return changeBrowser(
        false,
        "Allow notifications in your browser settings.",
      );
    const previous = new Set(storedList(key + "-sent"));
    const pending = list.filter((e) => !previous.has(e.id));
    if (!pending.length) return;
    try {
      const alert = new Notification("phooey! budget", {
        body:
          pending.length === 1
            ? "1 new household reminder"
            : pending.length + " new household reminders",
        tag: key,
      });
      alert.onclick = () => {
        window.focus();
        openReminders(demo, household.id);
        alert.close();
      };
      const visible = new Set(list.map((item) => item.id));
      const history = [...previous]
        .filter((id) => !visible.has(id))
        .slice(-1000);
      localStorage.setItem(
        key + "-sent",
        JSON.stringify([...history, ...visible]),
      );
    } catch {
      changeBrowser(
        false,
        "This browser couldn’t show alerts. Check its notification settings.",
      );
    }
  }, [enabled, prefs, error, key, list, demo, household.id]);

  async function email(
    changes: Partial<Pick<Delivery, "topics" | "weeklyDigest">>,
  ) {
    if (saving.current) return;
    saving.current = true;
    current.current++;
    setBusy(true);
    setError("");
    try {
      update(
        await request<Delivery>(household.id, "/notifications", {
          ...changes,
          emailRevision: prefs?.emailRevision,
        }),
      );
    } catch (e) {
      setError("Couldn’t save email settings. " + describeError(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  function inApp(topic: Topic, checked: boolean) {
    const next = checked
      ? hidden.filter((h) => h !== topic)
      : [...hidden, topic];
    localStorage.setItem(key + "-hide", JSON.stringify(next));
    setHidden(next);
  }
  return {
    panel,
    unread,
    showPanel,
    prefs,
    list,
    error,
    busy,
    email,
    inApp,
    hidden,
    toggleBrowser,
    browserMessage,
    enabled,
    retry: () => reload((n) => n + 1),
  };
}

const Notifications = createContext<ReturnType<typeof useReminders> | null>(
  null,
);
export function NotificationProvider({ children }: { children: ReactNode }) {
  const state = useReminders();
  return (
    <Notifications.Provider value={state}>{children}</Notifications.Provider>
  );
}

export function ReminderShortcut({ open }: { open: () => void }) {
  const { list, panel, unread } = useContext(Notifications)!;
  if (!list.length || panel) return null;
  const title = unread
    ? unread + (unread === 1 ? " new reminder" : " new reminders")
    : "Reminders";
  return (
    <button
      type="button"
      className="reminder-shortcut"
      title={title}
      aria-label={title}
      onClick={open}
    >
      <Bell aria-hidden />
      <span>Reminders</span>
      {unread > 0 && <b>{unread > 99 ? "99+" : unread}</b>}
    </button>
  );
}

export function NotificationCenter() {
  const { data, go, demo, session } = useBudget();
  const {
    showPanel,
    prefs,
    list,
    error,
    busy,
    email,
    inApp,
    hidden,
    toggleBrowser,
    browserMessage,
    enabled,
    retry,
  } = useContext(Notifications)!;
  useEffect(() => {
    showPanel(true);
    return () => showPanel(false);
  }, [showPanel]);
  const selected = prefs?.topics ?? [];
  const weekly = prefs?.weeklyDigest ?? false;
  const disabled = (checked: boolean) =>
    busy || !prefs || (!prefs.available && !checked);
  return (
    <div className="preferences notification-settings">
      <section>
        {prefs?.emailRevision && (
          <p className="muted">
            You unsubscribed from Budget email. Only the items you turn back on
            here will be sent for this household.
          </p>
        )}
        <button
          type="button"
          className="digest-choice"
          role="switch"
          aria-checked={weekly}
          aria-label="Weekly digest by email"
          aria-describedby="digest-description"
          disabled={disabled(weekly)}
          onClick={() => void email({ weeklyDigest: !weekly })}
        >
          <ChartColumn aria-hidden />
          <strong>Weekly digest</strong>
          <i aria-hidden />
          <span id="digest-description">
            Get a recap of last week’s income and spending, with charts and your
            current spending limits. Emailed every Monday around 8 AM (
            {data.settings.timeZone}).
          </span>
        </button>
        {error ? (
          <p className="error" role="alert">
            {error} <button onClick={retry}>Reload settings</button>
          </p>
        ) : !prefs ? (
          <p className="muted" role="status">
            Loading email settings…
          </p>
        ) : (
          !prefs.available && (
            <p className="muted">
              {demo
                ? "Email is off in the sample household."
                : session.hosted
                  ? "Email delivery is unavailable. You can still turn off existing subscriptions."
                  : "Email requires a hosted Budget account."}
            </p>
          )
        )}
      </section>
      <section>
        <h2>Reminders</h2>
        <p className="muted">
          In-app choices apply to this browser. Reminder emails include counts
          only.
        </p>
        <table className="reminder-table" aria-label="Reminder preferences">
          <thead>
            <tr>
              <th scope="col">Topic</th>
              <th scope="col">
                <Monitor aria-hidden />
                In app
              </th>
              <th scope="col">
                <Mail aria-hidden />
                Email
              </th>
            </tr>
          </thead>
          <tbody>
            {(Object.keys(topics) as Topic[]).map((t) => (
              <tr key={t}>
                <td>{topics[t]}</td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={topics[t] + " in app"}
                    checked={!hidden.includes(t)}
                    onChange={(e) => inApp(t, e.target.checked)}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={topics[t] + " by email"}
                    disabled={disabled(selected.includes(t))}
                    checked={selected.includes(t)}
                    onChange={(e) =>
                      void email({
                        topics: e.target.checked
                          ? [...selected, t]
                          : selected.filter((topic) => topic !== t),
                      })
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">
          Need to follow up on a reimbursement? Set or clear a reminder date for
          a tag in <a href={demo ? "#demo/tags" : "#tags"}>Organize → Tags</a>.
        </p>
      </section>
      <section className="pref-line">
        <div>
          <h2>Browser alerts</h2>
          <p className="muted">
            Get alerts for in-app reminders while Budget is open.
          </p>
          {browserMessage && <p role="status">{browserMessage}</p>}
        </div>
        <button className="secondary" onClick={toggleBrowser}>
          {enabled ? <BellOff aria-hidden /> : <Bell aria-hidden />}
          {enabled ? "Turn off browser alerts" : "Enable browser alerts"}
        </button>
      </section>
      <section>
        <h2>In-app reminders</h2>
        {list.length ? (
          list.map((item) => (
            <div className="pref-line" key={item.id}>
              {item.text}
              <button
                className="quiet"
                aria-label={"Review " + item.text}
                onClick={() =>
                  go(
                    item.topic === "bills"
                      ? "scheduled"
                      : item.topic === "tags"
                        ? "tags"
                        : item.topic === "prices"
                          ? "assets"
                          : "household",
                  )
                }
              >
                Review
              </button>
            </div>
          ))
        ) : (
          <p className="muted">No reminders today.</p>
        )}
      </section>
    </div>
  );
}
