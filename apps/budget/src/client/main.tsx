import { InlineWordmark } from "../../../../packages/shared/InlineWordmark";
import logo from "./assets/phooey.svg";
import { canTransact } from "../../../../packages/shared/account-kinds";
import {
  Activity,
  lazy,
  Suspense,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeftRight,
  ChartNoAxesCombined,
  CalendarDays,
  CalendarClock,
  LayoutDashboard,
  ListChecks,
  CircleUserRound,
  Shapes,
  Plug,
  Settings2,
  Moon,
  Sun,
  Landmark,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronRight,
  ChevronLeft,
  Plus,
  Menu,
  X,
} from "lucide-react";
import { calculate, addDays, dateInZone } from "../engine";
import type { Household as Home, Session } from "../model";
import * as api from "../api";
import { Access, Landing, Gate } from "./Access";
import { useLocation, useIdentity } from "./identity";
import { Context, useRecords, type Page } from "./workspace";
import { Brand, Dialog } from "./shared";
import { ReportDatePicker } from "./ReportDatePicker";
import { reportDates, type ReportRange } from "./report-range";
import { active, describeError, range, type RegisterQuery } from "./format";
import { Budget } from "./Budget";
import { ProductHub } from "../../../../packages/shared/ProductHub";
import { WalkthroughGuide } from "../../../../packages/shared/Walkthrough";
import { BudgetWalkthrough, createWalkthroughRequest } from "./BudgetWalkthrough";
const Plan = lazy(async () => ({ default: (await import("./Plan")).Plan }));
import { TransactionForm, loadEntry } from "./transaction-editor";
const Transactions = lazy(async () => ({
  default: (await import("./Transactions")).Transactions,
}));
const AccountForm = lazy(async () => ({
  default: (await import("./Accounts")).AccountForm,
}));
const Scheduled = lazy(async () => ({
  default: (await import("./Scheduled")).Scheduled,
}));
const BillForm = lazy(async () => ({
  default: (await import("./Scheduled")).BillForm,
}));
import { applyPreferences } from "./Personal";
import { NotificationCenter, NotificationProvider, openReminders, ReminderShortcut } from "./Notifications";
const Payees = lazy(async () => ({
  default: (await import("./Payees")).Payees,
}));
const Wealth = lazy(async () => ({
  default: (await import("./Wealth")).Wealth,
}));
import "./improvements.css";
const Connections = lazy(() => import("./Connections"));
const Settings = lazy(async () => ({
  default: (await import("./Settings")).Settings,
}));
import "./style.css";
import "../../../invoicer/src/suite/shell.css";
import "./workspace.css";

const Calendar = lazy(() => import("./Calendar"));
const Reports = lazy(() => import("./Reports"));
const pages = [
  ["budget", "Dashboard", LayoutDashboard],
  ["plan", "Budget", ListChecks],
  ["transactions", "Transactions", ArrowLeftRight],
  ["calendar", "Calendar", CalendarDays],
  ["wealth", "Accounts", Landmark],
  ["scheduled", "Scheduled", CalendarClock],
  ["reports", "Reports", ChartNoAxesCombined],
  ["organize", "Organize", Shapes],
  ["connections", "Connections", Plug],
] as const;
const demoUser: Session = {
  name: "Sample household",
  hosted: false,
  userId: "demo",
  households: [{ name: "Parker household", id: "demo", role: "owner" }],
};
type FrameProps = {
  demo: boolean;
  page: Page;
  week?: string;
  spreadsheet?: boolean;
  session: Session;
  household: Home;
  requestWalkthrough: typeof api.walkthrough;
  change: (hash: string, replace?: boolean) => void;
  switchTo: (id: string) => void;
  signOut: () => Promise<void>;
  onExpired: () => void;
};

function isDirectory(
  page?: Page,
): page is "organize" | "rules" | "payees" | "tags" {
  return (
    page === "organize" ||
    page === "rules" ||
    page === "payees" ||
    page === "tags"
  );
}
function Frame({
  demo,
  page: requestedPage,
  week,
  spreadsheet,
  session,
  household,
  requestWalkthrough,
  change,
  switchTo,
  signOut,
  onExpired,
}: FrameProps) {
  const bundled = import.meta.env.BASE_URL === "/budget/";
  const portal = bundled ? undefined : session.portal;
  const accountUrl =
    portal && (session.accountUrl || portal + "/cloud/account?plan=budget");
  const hasHub = !session.budgetOnly && (bundled || !!session.financeUrl);
  // Existing #hub links open the menu over the dashboard.
  const page = requestedPage === "hub" ? "budget" : requestedPage;
  const { data, replaceDemo, problem, save, refresh, notice, message } =
    useRecords(household.id, demo, onExpired);
  const preferenceKey = household.id + ":" + session.userId;
  const themeKey = "budget-theme:" + preferenceKey;
  const [darkMode, setDarkMode] = useState(
    () => localStorage.getItem(themeKey) === "dark",
  );
  function changeDarkMode(enabled: boolean) {
    localStorage.setItem(themeKey, enabled ? "dark" : "");
    setDarkMode(enabled);
  }
  useLayoutEffect(() => {
    applyPreferences(preferenceKey);
    return () => {
      delete document.documentElement.dataset.theme;
      delete document.documentElement.dataset.density;
    };
  }, [preferenceKey, darkMode]);
  const prevPage = useRef(page);
  useEffect(() => {
    if (prevPage.current !== page) void refresh();
    prevPage.current = page;
    if (demo) return;
    function check() {
      if (!document.hidden && !document.querySelector("dialog[open]"))
        void refresh();
    }
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [demo, page, refresh]);
  const [menu, setMenu] = useState(false);
  const mobileMenuButton = useRef<HTMLButtonElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector("dialog[open]")
      ) {
        setMenu(false);
        requestAnimationFrame(() =>
          (menuTrigger.current ?? mobileMenuButton.current)?.focus(),
        );
      }
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [menu]);
  const sidebarKey = "budget-sidebar:" + session.userId;
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem(sidebarKey) === "collapsed",
  );
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const [editor, open] = useState<ReactNode>(null);
  const [selected, selectDay] = useState("");
  const [dashboardTools, setDashboardTools] = useState<HTMLDivElement | null>(null);
  const [reportRange, setReportRange] = useState<ReportRange>(() =>
    week ? { start: week, end: addDays(week, 6) } : "month",
  );
  useEffect(() => {
    if (week) setReportRange({ start: week, end: addDays(week, 6) });
  }, [week]);
  const [filter, setFilter] = useState<RegisterQuery>();
  const [jump, setJump] = useState<string | null>(null);
  const close = () => open(null);
  const today = dateInZone(data?.settings.timeZone ?? "UTC");
  const dates = useMemo(
    () => reportDates(today, reportRange, data),
    [today, reportRange, data],
  );
  const day = selected || today;
  const result = useMemo(() => data && calculate(data, day), [data, day]);
  // Keep the originating report, plan or dashboard alive while inspecting
  // its transactions. Activity detaches dialog effects while the source is hidden.
  const [origin, setOrigin] = useState<{
    page: Page;
    focus: Element | null;
    y: number;
  }>();
  useEffect(() => {
    if (
      !origin ||
      page === "transactions" ||
      (origin.page === "plan" && isDirectory(page))
    )
      return;
    if (origin.page === page) {
      const id = requestAnimationFrame(() => {
        window.scrollTo(0, origin.y);
        if (origin.focus instanceof HTMLElement && origin.focus.isConnected)
          origin.focus.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(id);
    }
    setOrigin(undefined);
  }, [origin, page]);
  const go = (target: Page, query?: RegisterQuery) => {
    if (
      target === "transactions" ||
      (target === "organize" && page === "plan")
    ) {
      setOrigin(
        query &&
          (["budget", "reports", "plan", "wealth"].includes(page) ||
            isDirectory(page))
          ? { page, focus: document.activeElement, y: window.scrollY }
          : undefined,
      );
    }
    setFilter(query);
    if (menu)
      requestAnimationFrame(() =>
        pageHeading.current?.focus({ preventScroll: true }),
      );
    setMenu(false);
    close();
    change((demo ? "#demo/" : "#") + target);
  };
  const navPage = isDirectory(page)
    ? "organize"
    : page === "accounts" || page === "assets"
      ? "wealth"
      : page;
  const directory = isDirectory(page)
    ? page
    : isDirectory(origin?.page)
      ? origin.page
      : undefined;
  const title =
    navPage === "notifications"
      ? "Reminders"
      : navPage === "wealth"
        ? "Accounts & assets"
        : (pages.find(([id]) => id === navPage)?.[1] ?? "Settings");
  useEffect(() => {
    document.title = title + " · phooey! budget";
    const showHub = hasHub && requestedPage === "hub";
    setMenu(showHub && window.matchMedia("(max-width: 850px)").matches);
    open(null);
  }, [title, hasHub, requestedPage]);
  if (!data || !result)
    return (
      <Gate
        title={problem ? "Can’t open this household" : "Opening your budget…"}
      >
        {problem && (
          <>
            <p role="alert" className="error">
              {problem}
            </p>
            <button className="primary" onClick={() => void refresh()}>
              Try again
            </button>
            {session.households
              .filter((h) => h.id !== household.id)
              .map((h) => (
                <button key={h.id} onClick={() => switchTo(h.id)}>
                  Open {h.name}
                </button>
              ))}
            <button onClick={() => void signOut()}>Sign out</button>
          </>
        )}
      </Gate>
    );
  const owner = household.role === "owner";
  const edit = household.role !== "viewer";
  const period = result.period;
  const changeDay = (date: string) =>
    selectDay(
      date >= period.start &&
        date < period.end &&
        today >= period.start &&
        today < period.end
        ? ""
        : date,
    );
  const addAccount = !active(data.accounts).some(canTransact);
  const addBill = page === "scheduled" && !addAccount;
  const showPeriod = page === "plan";
  const homeChoices = session.households.map((h) => (
    <button
      type="button"
      className={"choice " + (h.id === household.id ? "selected" : "")}
      key={h.id}
      onClick={() => {
        setMenu(false);
        close();
        switchTo(h.id);
      }}
    >
      {h.id === household.id ? data.settings.name : h.name}
      <small>{h.role}</small>
    </button>
  ));
  const accountLabel = session.budgetOnly ? "Budget sign-in" : "phooey! account";
  const settingsActive = page === "settings" || page === "household";
  const themeLabel = darkMode ? "Switch to light mode" : "Switch to dark mode";
  const showReminders = () => {
    setMenu(false);
    close();
    openReminders(demo, household.id);
  };
  const user = (
    <div className="user">
      {demo && <small>Changes reset on exit</small>}
      <ReminderShortcut open={showReminders} />
      <button
        data-page="settings"
        aria-label="Settings"
        title={collapsed ? "Settings" : undefined}
        aria-current={settingsActive ? "page" : undefined}
        onClick={() => go("settings")}
      >
        <Settings2 aria-hidden />
        <span>Settings</span>
      </button>
      <button
        type="button"
        className="theme-toggle"
        aria-label={themeLabel}
        title={themeLabel}
        onClick={() => changeDarkMode(!darkMode)}
      >
        {darkMode ? <Sun aria-hidden /> : <Moon aria-hidden />}
      </button>
      {hasHub && (
        <ProductHub
          product="budget"
          logo={logo}
          key={requestedPage}
          accountUrl={accountUrl}
          financeUrl={bundled ? "/" : session.financeUrl + "/cloud/open"}
          invoicerUrl={bundled ? "/invoicer/" : session.financeUrl + "/invoicer/"}
          collapsed={collapsed}
          initiallyOpen={requestedPage === "hub"}
        />
      )}
      {!hasHub && accountUrl && (
        <a aria-label={accountLabel} href={accountUrl}>
          <CircleUserRound aria-hidden />
          <span>
            {session.budgetOnly ? accountLabel : <><InlineWordmark src={logo} /> account</>}
          </span>
        </a>
      )}
      <button
        aria-label={demo ? "Exit sample" : "Sign out"}
        title={demo ? "Exit sample" : "Sign out"}
        onClick={() => void signOut()}
      >
        <LogOut />
        <span>{demo ? "Exit sample" : "Sign out"}</span>
      </button>
    </div>
  );
  const workspace = (
    <BudgetWalkthrough
      page={page}
      needsAccount={addAccount}
      request={requestWalkthrough}
    >
      <div className={collapsed ? "shell collapsed" : "shell"} data-view={page}>
        <aside className={menu ? "expanded" : ""}>
          <div className="sidebar-top">
            <Brand
              home={demo ? "#demo/budget" : "#budget"}
              onHome={() => go("budget")}
            />
            {demo && <span className="sample">Sample data</span>}
            <button
              className="sidebar-toggle"
              aria-expanded={!collapsed}
              aria-controls="navigation"
              aria-label={toggleLabel}
              title={toggleLabel}
              onClick={() => {
                setCollapsed(!collapsed);
                localStorage.setItem(
                  sidebarKey,
                  collapsed ? "expanded" : "collapsed",
                );
              }}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
          </div>
          <ReminderShortcut open={showReminders} />
          <button
            ref={mobileMenuButton}
            className="mobile-menu"
            aria-expanded={menu}
            aria-controls="navigation"
            aria-label="Menu"
            onClick={(event) => {
              menuTrigger.current = event.currentTarget;
              setMenu(!menu);
            }}
          >
            {menu ? <X /> : <Menu />}
          </button>
          <nav id="navigation" aria-label="Budget">
            {pages.map(([id, label, Icon]) => (
              <button
                key={id}
                data-page={id}
                data-walkthrough={"nav-" + id}
                aria-label={label}
                title={collapsed ? label : undefined}
                aria-current={navPage === id ? "page" : undefined}
                className={navPage === id ? "selected" : ""}
                onClick={() => go(id)}
              >
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          {user}
        </aside>
        <main
          data-sample={demo || undefined}
          aria-label={demo ? "Sample budget" : undefined}
        >
          {page !== "calendar" && <header className="page-title">
            <h1 ref={pageHeading} tabIndex={-1}>
              {title}
            </h1>
            {(page === "budget" || page === "reports") && (
              <ReportDatePicker
                dates={dates}
                value={reportRange}
                onChange={setReportRange}
              />
            )}
            {page === "budget" && <div className="dashboard-tools" ref={setDashboardTools} />}
            {showPeriod && (
              <div className="period">
                <button
                  aria-label="Previous period"
                  onClick={() => selectDay(addDays(period.start, -1))}
                >
                  <ChevronLeft />
                </button>
                <button
                  className="period-name"
                  aria-label={"Choose period, " + range(period)}
                  onClick={() => setJump(day)}
                >
                  <CalendarDays aria-hidden />
                  {range(period)}
                </button>
                <button
                  aria-label="Next period"
                  onClick={() => selectDay(period.end)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
            {showPeriod && (today < period.start || today >= period.end) && (
              <button className="quiet" onClick={() => selectDay("")}>
                Today
              </button>
            )}
            {[
              "budget",
              "plan",
              "transactions",
              "scheduled",
            ].includes(page) &&
              edit && (
                <button
                  className="primary"
                  data-walkthrough={
                    addAccount && page === "budget"
                      ? "add-account"
                      : !addAccount && page === "transactions"
                        ? "add-transaction"
                        : undefined
                  }
                  data-walkthrough-action={
                    addAccount ? "Open account form" : "Open transaction form"
                  }
                  data-walkthrough-detail={
                    !addAccount && page === "transactions"
                      ? "Choose Add transaction to record a purchase. If your bank already imported it, skip this step to avoid a duplicate."
                      : undefined
                  }
                  onPointerEnter={
                    !addAccount && !addBill ? loadEntry : undefined
                  }
                  onFocus={!addAccount && !addBill ? loadEntry : undefined}
                  onClick={() =>
                    open(
                      addAccount ? (
                        <AccountForm />
                      ) : addBill ? (
                        <BillForm />
                      ) : (
                        <TransactionForm />
                      ),
                    )
                  }
                >
                  <Plus />
                  {addAccount
                    ? "Add account"
                    : addBill
                      ? "Add scheduled item"
                      : "Add transaction"}
                </button>
              )}
            {demo && <span className="sample">Sample data</span>}
          </header>}
          <WalkthroughGuide />
          {!!problem && (
            <p className="error" role="alert">
              {problem} <button onClick={() => void refresh()}>Retry</button>
            </p>
          )}
          {!!message && (
            <div role="status" className="notice">
              {message}
              <button aria-label="Dismiss" onClick={() => notice("")}>
                <X />
              </button>
            </div>
          )}
          {!edit && (
            <p className="muted">
              You have read-only access to this household.
            </p>
          )}
          {session.ownUnavailable && (
            <p className="error">
              We couldn’t open your own household. You can still use the
              households shared with you.
            </p>
          )}
          <Suspense fallback={<p role="status">Loading {title}…</p>}>
            {(page === "budget" || origin?.page === "budget") && (
              <Activity mode={page === "budget" ? "visible" : "hidden"}>
                <Budget dates={dates} tools={dashboardTools} />
              </Activity>
            )}
            {(page === "plan" || origin?.page === "plan") && (
              <Activity mode={page === "plan" ? "visible" : "hidden"}>
                <Plan />
              </Activity>
            )}
            {page === "transactions" && (
              <Transactions
                key={JSON.stringify([filter, spreadsheet])}
                spreadsheet={spreadsheet}
                initial={filter}
                backTo={origin?.page}
              />
            )}
            {page === "calendar" && (
              <Calendar heading={<h1 ref={pageHeading} tabIndex={-1}>{title}</h1>} />
            )}
            {page === "scheduled" && <Scheduled />}
            {(page === "reports" || origin?.page === "reports") && (
              <Activity mode={page === "reports" ? "visible" : "hidden"}>
                <Suspense fallback={<p role="status">Loading reports…</p>}>
                  <Reports selection={dates} />
                </Suspense>
              </Activity>
            )}
            {(navPage === "wealth" || origin?.page === "wealth") && (
              <Activity mode={navPage === "wealth" ? "visible" : "hidden"}>
                <Wealth page={page === "accounts" || page === "assets" ? page : "wealth"} />
              </Activity>
            )}
            {directory && (
              <Activity mode={isDirectory(page) ? "visible" : "hidden"}>
                {origin?.page === "plan" && (
                  <button className="quiet" onClick={() => go("plan")}>
                    Back to Budget
                  </button>
                )}
                <Payees
                  tab={directory}
                  branch={page === "organize" ? filter?.category : undefined}
                />
              </Activity>
            )}
            {page === "notifications" && <NotificationCenter />}
            {page === "connections" && <Connections />}
            {(page === "settings" || page === "household") && (
              <Settings
                key={location.hash}
                sharing={page === "household"}
                homes={homeChoices}
                onRemoved={onExpired}
              />
            )}
          </Suspense>
        </main>
        <div
          className="budget-dock"
          role="navigation"
          aria-label="Quick access"
          hidden={menu}
        >
          {pages
            .filter(([key]) =>
              ["budget", "plan", "transactions", "reports"].includes(key),
            )
            .map(([key, label, Icon]) => (
              <button
                key={key}
                data-walkthrough={"nav-" + key}
                aria-current={page === key ? "page" : undefined}
                aria-label={label}
                onClick={() => go(key)}
              >
                <Icon aria-hidden />
                {key === "transactions" ? "Activity" : label}
              </button>
            ))}
          <button
            aria-label="More pages"
            data-walkthrough="nav-more"
            aria-controls="navigation"
            aria-expanded={menu}
            onClick={(event) => {
              menuTrigger.current = event.currentTarget;
              setMenu(true);
              window.scrollTo(0, 0);
              requestAnimationFrame(() =>
                mobileMenuButton.current?.focus({ preventScroll: true }),
              );
            }}
          >
            <Menu aria-hidden />
            More
          </button>
        </div>
        <Suspense fallback={<div role="status">Opening…</div>}>
          {editor}
        </Suspense>
        {jump !== null && (
          <Dialog
            title="Go to a period"
            close={() => setJump(null)}
            action="Show period"
            onSave={async () => changeDay(jump)}
          >
            <label>
              Choose any day in the period
              <input
                required
                type="date"
                value={jump}
                onChange={(e) => setJump(e.target.value)}
              />
            </label>
          </Dialog>
        )}
      </div>
    </BudgetWalkthrough>
  );
  return (
    <Context.Provider
      value={{
        data,
        day,
        today,
        result,
        demo,
        household,
        session,
        darkMode,
        changeDarkMode,
        owner,
        edit,
        go,
        changeDay,
        save,
        refresh,
        notice,
        replaceDemo,
        open,
        close,
      }}
    >
      <NotificationProvider viewing={page === "notifications"}>
        {workspace}
      </NotificationProvider>
    </Context.Provider>
  );
}

function PromoRedirect({ url }: { url: string }) {
  useEffect(() => location.replace(url), [url]);
  return null;
}

function App() {
  const { route, change } = useLocation();
  const { demo, invite, page } = route;
  const { session, config, loading, error, verify, signedIn } =
    useIdentity(demo);
  const requestWalkthrough = useMemo(createWalkthroughRequest, [session?.userId]);
  const [activeId, switchTo] = useState("");
  useEffect(() => {
    if (route.household) switchTo(route.household);
  }, [route.household]);
  const [failure, setFailure] = useState("");
  const expire = useCallback(() => {
    switchTo("");
    void verify();
  }, [verify]);
  const signOut = async () => {
    try {
      if (!demo) await api.logout();
      switchTo("");
      setFailure("");
      if (!invite) change("#", true);
      if (!demo) void verify();
    } catch (e) {
      setFailure(describeError(e));
    }
  };
  const user = demo ? demoUser : session;
  if (!demo && loading) return <Gate title="Opening Budget…" />;
  if (!demo && (!config || error)) {
    if (invite || route.signIn)
      return (
        <Gate title="Can’t connect to Budget">
          <p role="alert" className="error">
            {error}
          </p>
          <button className="primary" onClick={() => void verify()}>
            Retry
          </button>
          <a href="#demo/budget">Explore the sample</a>
        </Gate>
      );
    return (
      <Landing config={config} error={error} retry={() => void verify()} />
    );
  }
  let content: ReactNode;
  if ((invite || (!user && route.signIn)) && config)
    content = (
      <Access
        key={invite}
        config={config}
        invite={invite}
        next={route.next}
        session={session}
        signOut={signOut}
        signedIn={(user) => {
          signedIn(user);
          change(
            route.household || ["#notifications", "#data", "#periods"].includes(
              location.hash,
            )
              ? location.hash
              : "#" + page,
            true,
          );
        }}
        joined={(id) => {
          switchTo(id);
          change("#budget", true);
          void verify();
        }}
      />
    );
  else if (!user && config?.promoUrl)
    content = <PromoRedirect url={config.promoUrl} />;
  else if (!user)
    content = (
      <Landing config={config} error={error} retry={() => void verify()} />
    );
  else {
    const home = user.households.find(
      (h) => h.id === (route.household ?? activeId),
    ) ?? (route.household ? undefined : user.households[0]);
    content = !home && route.household ? (
      <Gate title="This household is unavailable">
        <p>Check that you signed in with the account that received the email.</p>
        <button className="primary" onClick={() => change("#budget", true)}>
          Open Budget
        </button>
        <button onClick={() => void signOut()}>Sign out</button>
      </Gate>
    ) : home ? (
      <Frame
        key={JSON.stringify([demo, user.userId, home.id, home.role])}
        page={page}
        week={route.week}
        spreadsheet={route.spreadsheet}
        change={change}
        switchTo={(id) => {
          switchTo(id);
          if (route.household) change("#household", true);
        }}
        session={user}
        demo={demo}
        household={home}
        requestWalkthrough={requestWalkthrough}
        signOut={signOut}
        onExpired={expire}
      />
    ) : (
      <Gate
        title={
          user.ownUnavailable
            ? "Your household is unavailable"
            : user.portal && !user.budgetOnly ? "Set up Budget" : "No active household"
        }
      >
        <p>
          {user.ownUnavailable
            ? "Try again in a moment."
            : user.portal && !user.budgetOnly
              ? "Start a trial or check your Budget plan. If someone invited you to a household, open their invitation to join."
              : "Open an invitation from a household owner."}
        </p>
        {user.portal && (
          <a className="primary" href={user.budgetOnly ? user.accountUrl : user.portal + "/cloud/account?plan=budget"}>
            {user.budgetOnly ? "Budget sign-in" : "View my Budget plan"}
          </a>
        )}
        <button className="secondary" onClick={() => void verify()}>
          Refresh
        </button>
        <button className="quiet" onClick={() => void signOut()}>
          Sign out
        </button>
      </Gate>
    );
  }
  return (
    <>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {content}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
