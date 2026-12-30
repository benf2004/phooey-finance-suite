import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "../model";
import * as api from "../api";
import { describeError } from "./format";
import { budgetPage } from "../routes";

// Household links carry only an ID and, for digests, a Monday.
export function householdTools(hash: string) {
  const match =
    /^#settings\?household=([a-zA-Z0-9_-]{1,64})&section=(danger|data)$/.exec(
      hash,
    );
  if (match) return { household: match[1], section: match[2] };
}

// Keep them out of the hosted sign-in redirect's page-name allowlist.
function emailLink(hash: string) {
  const tools = householdTools(hash);
  if (tools)
    return { name: "settings", household: tools.household, week: undefined };
  const sheet =
    /^#transactions\?household=([a-zA-Z0-9_-]{1,64})&view=spreadsheet$/.exec(
      hash,
    );
  if (sheet)
    return {
      name: "transactions",
      household: sheet[1],
      week: undefined,
      spreadsheet: true,
    };
  const match =
    /^#(notifications|reports|plan|connections)\?household=([a-zA-Z0-9_-]{1,64})(?:&week=(\d{4}-\d\d-\d\d))?$/.exec(
      hash,
    );
  if (!match) return;
  const [, name, household, week] = match;
  if (week) {
    const monday = new Date(week + "T00:00:00Z");
    if (
      name !== "reports" ||
      week < "1900" ||
      week >= "9999" ||
      monday.getUTCDay() !== 1 ||
      !monday.toISOString().startsWith(week)
    )
      return;
  }
  return { name, household, week };
}

export function locationState(hash: string) {
  const demo = hash === "#demo" || hash.startsWith("#demo/");
  const link = emailLink(hash);
  const name = link?.name ?? hash.slice(demo ? 6 : 1);
  const page = budgetPage(name);
  const invite = new URLSearchParams(hash.slice(1)).get("invite") || "";
  return {
    page: page ?? "budget",
    demo,
    invite,
    household: link?.household,
    week: link?.week,
    spreadsheet: link?.spreadsheet,
    signIn: !!page || hash === "#sign-in",
    next: page && !demo && !invite ? name : undefined,
  };
}

const pendingLink = "budget-email-link";
export function rememberEmailLink() {
  const { hash } = window.location;
  if (emailLink(hash)) {
    sessionStorage.setItem(
      pendingLink,
      JSON.stringify({ hash, time: Date.now() }),
    );
  }
}

export function initialRoute() {
  const current = window.location.hash;
  const value = sessionStorage.getItem(pendingLink);
  if (value) {
    sessionStorage.removeItem(pendingLink);
    try {
      const { hash, time } = JSON.parse(value);
      const link = emailLink(hash);
      if (link && "#" + link.name === current && Date.now() - time < 600000) {
        window.history.replaceState(null, "", hash);
        return locationState(hash);
      }
    } catch {
      // Ignore corrupt return state.
    }
  }
  return locationState(current);
}

export function useLocation() {
  const [route, setRoute] = useState(initialRoute);
  useEffect(() => {
    const onHash = () => {
      setRoute(locationState(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const change = useCallback((hash: string, replace = false) => {
    if (replace)
      window.history.replaceState(
        null,
        "",
        location.pathname + location.search + hash,
      );
    else window.location.hash = hash;
    setRoute(locationState(hash));
    window.scrollTo(0, 0);
  }, []);
  return { route, change };
}

export type PublicSettings = Awaited<ReturnType<typeof api.bootstrap>>;
export function useIdentity(demo: boolean) {
  const [session, setSession] = useState<Session | null>(null);
  const [config, setConfig] = useState<PublicSettings | null>(null);
  const [loading, setLoading] = useState(!demo);
  const [error, setError] = useState("");
  const gen = useRef(0);
  const reset = useCallback(() => {
    gen.current++;
    setSession(null);
    setConfig(null);
    setError("");
    setLoading(true);
  }, []);
  const verify = useCallback(
    async (silent = false) => {
      if (demo) return;
      const current = ++gen.current;
      if (!silent) setLoading(true);
      try {
        const [info, user] = await Promise.all([
          api.bootstrap(),
          api.session(),
        ]);
        if (current !== gen.current) return;
        setConfig(info);
        setSession(user);
        setError("");
      } catch (e) {
        if (current !== gen.current) return;
        setSession(null);
        setError(describeError(e));
      } finally {
        if (current === gen.current) setLoading(false);
      }
    },
    [demo],
  );
  useEffect(() => {
    if (demo) {
      reset();
      setLoading(false);
      return;
    }
    void verify();
    return () => {
      gen.current++;
    };
  }, [demo, reset, verify]);
  useEffect(() => {
    if (!session || demo) return;
    const check = () => {
      if (!document.hidden) void verify(true);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        reset();
        void verify();
      }
    };
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", check);
    const timer = setInterval(check, 60000);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", restore);
    };
  }, [session, demo, verify, reset]);
  const signedIn = (user: Session) => {
    gen.current++;
    setError("");
    setLoading(false);
    setSession(user);
  };
  return { session, config, loading, error, verify, signedIn, reset };
}
