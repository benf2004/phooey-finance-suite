import { sandboxCustomer } from "./subscription-rollout";
import { canPlace } from "./shards";
import { z } from "zod";
import { rateLimit } from "../../finance/src/server/auth";
import { AppError, assert, hash, now, readJSON } from "../../finance/src/server/util";
import { profileSchema } from "../../finance/src/shared/profile";
import {
  accountJson,
  changeCredential,
  passwordLogin,
} from "./account-credentials";
import { termDate, trialSummary } from "./admin-trials";
import { canAddBudget, canSwitchTrial, eligibleForTrial } from "./billing";
import {
  hasAccess,
  hasBudget,
  hasFinance,
  readCookie,
  type Customer,
  type HostedEnv,
} from "./control";
import { escape, form, page } from "./html";
import {
  freshSession,
  providers,
  socialAccounts,
  socialLogins,
} from "./identities";
import { trialDays, annualPrices, isPlan, type Plan } from "./pricing";
import { budgetEmailPath } from "./budget-email-change";
import { budgetInvitesEnabled,pendingBudgetInvite,invitePath } from "./budget-invites";
import { budgetLoginFor,dedicatedBudgetEnabled } from "./suite-identities";

export async function saveHostedName(
  env: HostedEnv,
  c: Customer,
  input: unknown,
) {
  const result = profileSchema.safeParse(input);
  assert(
    result.success,
    400,
    result.error?.issues[0].message || "Check your display name.",
  );
  await env.CONTROL.prepare("UPDATE customers SET display_name=? WHERE id=?")
    .bind(result.data.displayName, c.id)
    .run();
  return result.data;
}

export async function accountUpdate(req: Request, env: HostedEnv, c: Customer) {
  assert(req.method === "POST", 405, "Use POST.");
  await rateLimit(env.CONTROL, "account-settings:" + c.id, 60, 300);
  const input = await readJSON(req, 4096);
  const field = new URL(req.url).pathname.slice("/cloud/account/".length);
  if (field === "credentials") return changeCredential(req, env, c, input);
  if (field === "name") {
    await saveHostedName(env, c, input);
  } else {
    const { value } = z
      .object({ value: z.string().trim() })
      .strict()
      .parse(input);
    if (field === "backup-email") {
      assert(
        !value || z.email().max(254).safeParse(value).success,
        400,
        "Enter a valid email address.",
      );
      if (value) {
        const login = env.MELODY ? await passwordLogin(env, c) : c;
        assert(
          ![login.email, c.email].some(
            (email) => email.toLowerCase() === value.toLowerCase(),
          ),
          400,
          "Choose a different email from your sign-in address.",
        );
      }
      await env.CONTROL.prepare(
        "UPDATE customers SET backup_email=? WHERE id=?",
      )
        .bind(value.toLowerCase() || null, c.id)
        .run();
    } else if (field === "backup-phone") {
      assert(
        !value ||
          (/^\+?[0-9 ().-]{7,32}$/.test(value) &&
            /^\d{7,15}$/.test(value.replace(/\D/g, ""))),
        400,
        "Enter a phone number with 7 to 15 digits.",
      );
      await env.CONTROL.prepare(
        "UPDATE customers SET backup_phone=? WHERE id=?",
      )
        .bind(value || null, c.id)
        .run();
    } else throw new AppError(404, "Unknown setting.");
  }
  return accountJson({ saved: field });
}

type Links = { dashboard: string; invoicer: string };
async function trialChooser(env: HostedEnv, c: Customer, selected: Plan | null) {
  const plans: Plan[] = env.BUDGET_ORIGIN ? ["bundle", "budget", "finance"] : ["finance"];
  const labels = { bundle: "Bundle", budget: "Budget", finance: "Finance + Invoicer" };
  const descriptions = {
    bundle: "Budget, Finance and Invoicer",
    budget: "Personal and household budgeting",
    finance: "Business finances and invoicing",
  };
  const options = await Promise.all(plans.map(async plan => ({
    plan,
    available: await canPlace(env, c.id, plan),
  })));
  return `<form class="trial-chooser" method="post" action="/cloud/trial">
    <p id="trial-terms">Try a plan for ${trialDays} days without a card. Your trial ends automatically. Annual prices exclude tax.</p>
    <fieldset aria-labelledby="workspace-title" aria-describedby="trial-terms">
      ${options.map(({ plan, available }) => `<label>
        <input type="radio" name="plan" value="${plan}" required${!available ? " disabled" : selected === plan ? " checked" : ""}>
        <span><strong>${labels[plan]}</strong><span>$${annualPrices[plan]}/year</span></span>
        <small>${available ? descriptions[plan] : "Temporarily unavailable"}</small>
      </label>`).join("")}
    </fieldset>
    ${options.some(option => option.available)
      ? `<button type="submit">Start my ${trialDays}-day free trial</button>`
      : '<p role="status">New signups are temporarily paused. Please try again later.</p>'}
  </form>`;
}

async function workspacePanel(
  c: Customer,
  links: Links | null,
  preferred: Plan | null,
  env: HostedEnv,
  invitePending: boolean,
) {
  const selected = preferred ?? "finance";
  const budgetOrigin = env.BUDGET_ORIGIN;
  const names = {
    budget: "Budget",
    finance: "Finance with Invoicer",
    bundle: "Finance, Invoicer and Budget",
  };
  const active = hasAccess(c);
  const grants = c.is_admin ? [] : trialSummary(c);
  const manualOnly = !c.free_plan && grants.length > 0 && c.paid_until <= now();
  const gift = c.gift_from <= now() && c.gift_until > now();
  const apple = (c.apple_until ?? 0) > now();
  const local = (c.trial_until ?? 0) > now();
  const paid=apple||c.paid_until>now();
  const plan = apple ? c.apple_plan! : local && !paid ? c.trial_plan! : active ? (gift ? "bundle" : c.plan) : selected;
  const remainingTrial = !local || (paid && (plan === "bundle" || plan === c.trial_plan))
    ? null : paid && c.trial_plan === "bundle"
      ? (plan === "budget" ? "finance" : "budget") : c.trial_plan;
  const price = annualPrices[plan];
  const extra = annualPrices.bundle - annualPrices.finance;
  const inTrial =
    !c.is_admin && !c.free_plan && c.paid_until > now() && c.trial_ends_at > now();
  const status = apple ? "App Store · "+(c.apple_renew?"Renews ":"Ends ")+termDate(c.apple_until!)
    : local && !paid ? "Free trial" : c.is_admin
    ? "Administrator · Full access included"
    : c.free_plan
      ? "Complimentary account · " + names[c.free_plan]
      : manualOnly ? "Free trial" : inTrial
        ? "Free trial through " +
          new Date(c.trial_ends_at * 1000).toISOString().slice(0, 10)
        : active
          ? "Active through " +
            new Date(c.paid_until * 1000).toISOString().slice(0, 10)
          : "Annual subscription";
  const sandbox = sandboxCustomer(env, c.id);
  const trial = !active && eligibleForTrial(c);
  const available = !trial && await canPlace(env, c.id, selected);
  const switchable = canSwitchTrial(env, c);
  const paused='<p role="status">New signups for this plan are temporarily paused. Please try again later.</p>';
  const budgetRequest = selected === "budget";
  return `<aside class="workspace-panel" aria-labelledby="workspace-title">
    <h2 id="workspace-title">${trial ? "Choose your plan" : budgetRequest && !hasBudget(c) ? (switchable ? "Budget trial" : "Budget subscription") : "Workspace"}</h2>
    <div class="settings-panel">
      ${trial ? invitePending
        ? `<p><a href="${invitePath}/manage">Finish or cancel your Budget invitation</a> before starting a trial.</p>`
        : await trialChooser(env, c, preferred)
        : `<p class="plan-status">${status}</p>`}
      ${trial || c.is_admin || c.free_plan || manualOnly || apple || (local&&!paid) ? "" : `<strong>${names[plan]}${gift ? " · Gift" : " · $" + price + "/year"}</strong>`}
      ${sandbox ? "<p>Test account · Use Budget on iOS for sandbox purchases.</p>" : ""}
      ${apple ? "<p>"+names[plan]+" · Manage your subscription with Apple.</p>" : ""}
      ${remainingTrial ? `<p>${names[remainingTrial]} trial through ${termDate(c.trial_until!)}. The trial ends without a charge.</p>
        ${!paid && c.trial_plan!=="bundle" && budgetOrigin ? form("/cloud/trial?plan=bundle","Try all three apps for the remaining days") : ""}
        ${!paid && !sandbox ? "<p>Subscribe now to start annual billing today. Other trial products keep their original end date.</p>"+ (Object.keys(names) as Plan[]).filter(p=>budgetOrigin||p==="finance").map(p=>form("/cloud/checkout?plan="+p,"Subscribe to "+names[p]+" · $"+annualPrices[p]+"/year")).join("") : ""}` : ""}
      ${grants.map(term => `<p>${term}.</p>`).join("")}
      ${manualOnly ? "<p>This trial ends automatically without a charge.</p>" : ""}
      ${switchable && budgetRequest ? `
        <p>Switching to Budget ends your Finance and Invoicer access today. Your trial end date stays the same.</p>
        <p>After the trial, Budget costs $${annualPrices.budget}/year plus applicable tax if you have a payment method on file.</p>
        ${!available?paused:form("/cloud/switch-trial", "Switch my trial to Budget")}
      ` : ""}
      ${switchable && !budgetRequest ? '<a href="/cloud/account?plan=budget">Looking for a Budget trial?</a>' : ""}
      ${c.is_admin && !links ? '<p class="form-error" role="status">All hosted workspaces are assigned. Add an empty workspace to open your dashboard.</p>' : ""}
      ${!active && !trial ? `
        ${plan === "budget" ? "<p>Enter transactions by hand, import CSV files or use your own separately billed SimpleFIN subscription.</p>" : ""}
        ${!available ? paused : sandbox ? "" : form("/cloud/checkout?plan=" + plan, "Continue to billing")}
        ${budgetOrigin && plan === "finance" ? `<a href="/cloud/account?plan=bundle">Add Budget for $${extra}/year</a>` : ""}
        ${plan === "bundle" ? '<a href="/cloud/account?plan=finance">Remove Budget</a>' : ""}
        ${budgetOrigin && plan !== "budget" ? `<a href="/cloud/account?plan=budget">Budget only · $${annualPrices.budget}/year</a>` : ""}
        ${plan === "budget" ? '<a href="/cloud/account?plan=finance">View Finance with Invoicer</a>' : ""}
      ` : ""}
      ${
        links
          ? `<a data-product="finance" class="button${active && !budgetRequest ? "" : " button-secondary"}" href="${escape(links.dashboard)}">Open Finance dashboard</a>
        <a data-product="invoicer" class="button button-secondary" href="${escape(links.invoicer)}">Open Invoicer</a>`
          : ""
      }
      ${budgetOrigin && hasBudget(c) ? `<a data-product="budget" class="button${budgetRequest ? "" : " button-secondary"}" href="${escape(budgetOrigin)}/auth/login">Open Budget</a>` : ""}
      ${budgetRequest && active && !hasBudget(c) && !switchable
        ? "<p>Your current plan doesn’t include Budget. You can still join a household by invitation.</p>" : ""}
      ${canAddBudget(env, c) ? form("/cloud/add-budget", `Add Budget for $${extra}/year`) +
        `<p>Review the change to $${annualPrices.bundle}/year and any prorated charge before confirming in Stripe.</p>` : ""}
      ${c.cancel_at > now() ? `<p>Your subscription ends ${termDate(c.cancel_at)} and won’t renew.</p>` : inTrial ? "<p>Use Manage billing to add a card or cancel. Without a payment method, your subscription ends automatically after the trial.</p>" : ""}
      ${!apple && c.stripe_customer ? form("/cloud/billing", "Manage billing") : ""}
      ${c.is_admin ? '<a class="admin-link" href="/admin">Manage hosted accounts <span aria-hidden="true">↗</span></a>' : ""}
    </div>
    <details class="account-id"><summary>Account ID</summary><code>${escape(c.id)}</code></details>
  </aside>`;
}

function row(
  field: string,
  label: string,
  value: string | null,
  action: string,
  badge = "",
) {
  return `<div class="setting-row">
    <div><h3>${label}</h3><div class="setting-value">${value ? escape(value) : "Not added"}${badge}</div></div>
    ${action ? `<button type="button" data-edit="${field}" aria-label="${action} ${label.toLowerCase()}" aria-haspopup="dialog">${action}</button>` : ""}
  </div>`;
}

async function socialPanel(
  req: Request,
  env: HostedEnv,
  c: Customer,
  hasPassword: boolean,
) {
  const [accounts, passkey, fresh] = await Promise.all([
    socialLogins(env, c.id),
    env.CONTROL.prepare(
      "SELECT 1 FROM login_keys WHERE customer=? AND role='primary' LIMIT 1",
    )
      .bind(c.id)
      .first(),
    freshSession(env, await hash(readCookie(req, "session"))),
  ]);
  const onlyLogin = accounts.length === 1 && !hasPassword && !passkey;
  const params = new URL(req.url).searchParams;
  let notice = "";
  const rows = providers.flatMap((provider) => {
    const { name } = socialAccounts[provider];
    const logins = accounts.filter((account) => account.provider === provider);
    const linked = logins.length > 0;
    const action = linked ? "Unlink" : "Link";
    if (params.get(linked ? "linked" : "unlinked") === provider)
      notice =
        name +
        (linked ? " linked." : " unlinked.") +
        " You’ve been signed out on other devices.";
    return (linked ? logins : [null]).map((login, index) => {
      const address =
        login?.email ||
        (login?.subject === c.subject && !hasPassword ? c.email : null);
      const caption = address || (linked ? "Linked" : "Not linked");
      const heading =
        name + (logins.length > 1 && !address ? " " + (index + 1) : "");
      const target =
        "/cloud/security/" +
        action.toLowerCase() +
        "?provider=" +
        provider +
        (login ? "&identity=" + login.key : "");
      const alternate = hasPassword
        ? "your email and password"
        : passkey
          ? "a passkey"
          : accounts.find((account) => account.key !== login?.key);
      const remaining =
        typeof alternate === "string"
          ? alternate
          : alternate
            ? socialAccounts[alternate.provider].name +
              (alternate.email ? " (" + alternate.email + ")" : "")
            : "";
      const label =
        name + (logins.length > 1 ? " " + (address || index + 1) : "");
      const help = linked
        ? "You won’t be able to sign in with this " +
          name +
          " account" +
          (address ? " (" + address + ")" : "") +
          ". You can still sign in with " +
          remaining +
          ". You’ll be signed out on other devices."
        : "";
      return `<div class="setting-row">
        <img src="/business/assets/${provider === "google" ? "google-g.png" : "apple.svg"}" alt="" width="26" height="26">
        <div><h3>${heading}${linked && address ? '<span class="verified">Linked</span>' : ""}</h3><div class="setting-value">${escape(caption)}</div></div>
        ${
          linked && onlyLogin
            ? '<span class="only-login">Only sign-in</span>'
            : fresh
              ? `<form method="post" action="${escape(target)}"${linked ? ` data-unlink="${name}" data-help="${escape(help)}"` : ""}>
            <button type="submit" aria-label="${action} ${escape(label)}">${action}</button>
          </form>`
              : ""
        }
      </div>`;
    });
  });
  return `<section id="social-accounts" aria-labelledby="social-title">
    <h2 id="social-title">Social accounts</h2>
    ${notice ? `<p class="social-notice" role="status">${notice}</p>` : ""}
    <div class="settings-panel">${rows.join("")}
      ${
        !fresh
          ? '<p class="social-help"><a href="/cloud/security/reauth?next=/cloud/account">Sign in again</a> to link or unlink accounts.</p>'
          : onlyLogin
            ? '<p class="social-help">Set a password, add a sign-in passkey or link another account before unlinking your only sign-in.</p>'
            : ""
      }
    </div>
  </section>`;
}

export async function accountPage(
  req: Request,
  env: HostedEnv,
  c: Customer,
  links: Links | null,
) {
  const login = env.MELODY
    ? await passwordLogin(env, c).catch(() => null)
    : null;
  const budgetLogin = dedicatedBudgetEnabled(env) ? await budgetLoginFor(env,c.id,"sponsor") : null;
  const budgetInvite=budgetInvitesEnabled(env)?await pendingBudgetInvite(env,c.id):null;
  const budgetEmail=budgetLogin?await env.CONTROL.prepare("SELECT email FROM customers WHERE id=?").bind(budgetLogin.personal).first<{email:string}>():null;
  const requested = new URL(req.url).searchParams.get("plan");
  const retry = readCookie(req, "signup_plan");
  const previousPlan = c.apple_plan ?? c.trial_plan ?? (c.paid_until ? c.plan
    : c.budget_trial_until ? (c.finance_trial_until ? "bundle" : "budget")
    : budgetLogin || budgetInvite ? "bundle" : eligibleForTrial(c) ? null : "finance");
  const selected = !env.BUDGET_ORIGIN
    ? "finance"
    : isPlan(requested) ? requested : c.checkout_plan ??
      (!budgetLogin && !budgetInvite && eligibleForTrial(c) && isPlan(retry) ? retry : previousPlan);
  const name = c.display_name || "";
  const initials = (name || c.email)
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();
  const password = login?.authId ? "Change" : "Set";
  const verified =
    '<span class="verified"><span aria-hidden="true">✓</span> Verified</span>';
  const backup = (field: string, label: string, value: string | null) =>
    row(
      field,
      label,
      value,
      value ? "Edit" : "Add",
      value ? '<span class="unverified">Unverified</span>' : "",
    );
  return page(
    "Account settings",
    `
    ${readCookie(req, "mobile") && links && hasFinance(c) ? form("/cloud/mobile/authorize", "Open workspace on iPhone") : ""}
    <p id="account-notice" role="status" aria-live="polite"></p>
    <div class="account-grid${!hasAccess(c) || selected === "budget" ? " needs-plan" : ""}">
      <div class="account-fields">
        <section aria-labelledby="profile-title">
          <h2 id="profile-title">Profile and sign-in</h2>
          <div class="settings-panel">
            <div class="name-row"><span class="profile-initials" aria-hidden="true">${escape(initials)}</span>
            ${row("name", "Display name", name, "Edit")}</div>
            ${row("email", "Email address", login?.email || c.email, login ? "Change" : "", verified)}
            ${login ? row("password", "Password", login.authId ? "••••••••••" : "No password set", password) : ""}
            ${env.MELODY && !login ? '<p class="form-error">Sign-in changes are temporarily unavailable. Refresh to try again.</p>' : ""}
            ${
              env.MELODY
                ? `<a class="setting-row security-link" href="/cloud/security">
              <div><h3>Sign-in and security</h3><div class="setting-value">Passkeys and two-factor authentication</div></div>
              <span aria-hidden="true">›</span></a>`
                : ""
            }
          </div>
        </section>
        ${env.MELODY ? await socialPanel(req, env, c, Boolean(login?.authId)) : ""}
        <section aria-labelledby="backup-title">
          <h2 id="backup-title">Backup contacts</h2>
          <div class="settings-panel">
            ${backup("backup-email", "Backup email", c.backup_email)}
            ${backup("backup-phone", "Backup phone number", c.backup_phone)}
          </div>
        </section>
        <section aria-labelledby="suite-title">
          <h2 id="suite-title">Shared account</h2>
          <div class="settings-panel">
            ${budgetInvite?`<a class="setting-row security-link" href="${invitePath}/manage"><div><h3>Budget login</h3><div class="setting-value">${escape(budgetInvite.email)} · Invitation pending</div></div><span aria-hidden="true">›</span></a>`:""}
            ${budgetLogin ? (budgetInvitesEnabled(env)&&budgetLogin.state==="active" ? `<div class="setting-row"><div><h3>Budget login</h3><div class="setting-value">${escape(budgetEmail?.email??"Separate sign-in")} · <a href="/cloud/signup/separate/manage">Manage access</a></div></div><a href="${budgetEmailPath}">Change email</a></div>` : `<a class="setting-row security-link" href="/cloud/signup/separate/manage"><div><h3>Budget login</h3><div class="setting-value">${escape(budgetEmail?.email??"Separate sign-in")} · ${budgetLogin.state==="active"?"Manage":"Suspended"}</div></div><span aria-hidden="true">›</span></a>`) : ""}
            <a class="setting-row security-link" id="sessions" href="/cloud/sessions">
              <div><h3>Active sessions</h3><div class="setting-value">Review sign-ins and sign out remotely</div></div><span aria-hidden="true">›</span>
            </a>
            <a class="setting-row security-link" id="gifts" href="/cloud/gifts">
              <div><h3>Suite gifts</h3><div class="setting-value">${env.SUITE_GIFT_CHECKOUT === "true" ? "Give or redeem a year of access" : "Redeem a gift code"}</div></div><span aria-hidden="true">›</span>
            </a>
            ${c.is_admin ? "" : `<a class="setting-row security-link" id="closure" href="/cloud/closure">
              <div><h3>Close account</h3><div class="setting-value">Review data, backups and subscription cancellation</div></div><span aria-hidden="true">›</span>
            </a>`}
          </div>
        </section>
      </div>
      ${await workspacePanel(c, links, selected, env, !!budgetInvite)}
    </div>
    <dialog id="editor" aria-labelledby="edit-title" aria-describedby="edit-help"
      data-name="${escape(name)}" data-email="${escape(login?.email || c.email)}"
      data-backup-email="${escape(c.backup_email || "")}" data-backup-phone="${escape(c.backup_phone || "")}" data-password="${password}">
      <form method="post">
        <h2 id="edit-title" tabindex="-1"></h2>
        <p id="edit-help"></p>
        <div id="edit-fields"></div>
        <p role="alert"></p>
        <p role="status"></p>
        <div class="edit-actions">
          <button type="button" id="remove-contact">Remove</button>
          <button type="button" id="cancel" class="button-secondary">Cancel</button>
          <button type="submit">Save</button>
        </div>
      </form>
    </dialog>
    <script defer src="/business/assets/account.js"></script>`,
    200,
    "settings",
  );
}
