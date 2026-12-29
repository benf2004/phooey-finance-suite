// Product intent is deliberately separate from both paid plans and the
// provider's return URL. Only these signup entry points can start a trial.
export type SignupProduct = "budget" | "finance" | "invoicer" | "mobile";
export const signupContinuation = "/cloud/signup/continue";
export const existingSignup = (product: SignupProduct) =>
  signupContinuation + "?open=" + product;
export const isExistingSignup = (value: string) =>
  /^\/cloud\/signup\/continue\?open=(budget|finance|invoicer|mobile)$/.test(
    value,
  );

export function signupProduct(
  destination: string,
  mobile: boolean,
  webBudget = false,
): SignupProduct | undefined {
  switch (destination) {
    case "/dashboard":
    case "/cloud/account?plan=finance":
    case "/cloud/finance":
      return "finance";
    case "/invoicer/":
    case "/cloud/invoicer":
      return "invoicer";
    case "/cloud/account":
      return mobile ? "mobile" : "budget";
    case "/cloud/open":
    case "/cloud/account?plan=budget":
    case "/cloud/account?plan=bundle":
      return "budget";
    case "/cloud/budget":
      // Joining a household and native Budget have their own activation rules.
      return webBudget ? "budget" : undefined;
  }
}
