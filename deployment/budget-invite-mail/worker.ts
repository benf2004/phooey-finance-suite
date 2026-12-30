import { z } from "zod";
import { formatBudgetMail, mailAddress } from "../../packages/shared/budget-mail";

import { configuredSender, sendBudgetMail, type BudgetSender } from "../../packages/shared/budget-sender";

type Env = BudgetSender & {
  ACCOUNT_ORIGIN?: string;
  BUDGET_ORIGIN?: string;
  BUDGET_MAIL_ADDRESS?: string;
};
const destination = "https://budget-invite.internal.invalid/send";
const validation = "https://budget-invite.internal.invalid/validate";
const connectivity = "https://budget-invite.internal.invalid/connectivity";
const accountOrigin = "https://account.phooey.foo";
const budgetOrigin = "https://budget.phooey.foo";
const email = z.email().max(254);
const inviteSubject = "Set up your Phooey Budget sign-in";
const changeSubject = "Verify your new Phooey Budget login";
const noticeSubject = "Your Phooey Budget sign-in changed";
const notice = "Your Budget sign-in email was changed. If this wasn’t you, contact support.";
// Only the opaque token crosses the binding. The unsubscribe destination
// and legal sender are fixed by the operator, never supplied by the caller.
const recipient = { to: email, unsubscribeToken: z.string().regex(/^[0-9a-f]{64}$/) };
const payload = z.union([
  z.object({ ...recipient, subject: z.literal(inviteSubject), url: z.string().max(400), expiresIn: z.literal(86400) }).strict(),
  z.object({ ...recipient, subject: z.literal(changeSubject), url: z.string().max(400), expiresIn: z.literal(1800) }).strict(),
  z.object({ ...recipient, subject: z.literal(noticeSubject), notice: z.literal(notice) }).strict(),
]);
const result=(ok:boolean,status:number,reason?:string)=>Response.json({ok,...(reason?{reason}:{})},{status,headers:{"Cache-Control":"no-store"}});
export async function deliver(req:Request,env:Env) {
  // A binding has no non-sending network probe. Report configuration only.
  if(req.url===connectivity&&req.method==="GET"){
    return configuredSender(env) ? result(true,200) : result(false,503,"sender-configuration");
  }
  // This Worker must be bound privately, with workers_dev and preview_urls off.
  // Exact internal URL, method, message schema, and known portal action only.
  const dry=req.url===validation;
  if((req.url!==destination&&!dry)||req.method!=="POST"||!req.headers.get("Content-Type")?.startsWith("application/json"))return result(false,404,"request");
  if(!configuredSender(env))return result(false,503,"sender-configuration");
  const body=await req.text();
  if(body.length>2048)return result(false,413,"payload-length");
  let message:z.infer<typeof payload>;
  try{message=payload.parse(JSON.parse(body));}catch{return result(false,400,"payload");}
  const account = env.ACCOUNT_ORIGIN ?? accountOrigin;
  const origin = env.BUDGET_ORIGIN ?? budgetOrigin;
  const address = mailAddress(origin, env.BUDGET_MAIL_ADDRESS);
  // Incomplete independent configuration must never fall back to Phooey’s
  // unsubscribe service or its account sign-in origin.
  if (!address || (origin === budgetOrigin) !== (account === accountOrigin))
    return result(false, 503, "sender-configuration");
  let url: string | undefined;
  if("url" in message){
    let link:URL;
    try{link=new URL(message.url);}catch{return result(false,400,"link");}
    const expected=message.subject===inviteSubject?"/cloud/signup/budget-invite":"/cloud/signup/budget-email/accept";
    if(link.origin!==account||link.protocol!=="https:"||link.pathname!==expected||link.username||link.password||link.hash||[...link.searchParams.keys()].length!==1||!/^[-_A-Za-z0-9]{43}$/.test(link.searchParams.get("token")||""))return result(false,400,"link");
    url = link.href;
  }
  const mail = formatBudgetMail({
    kind: message.subject === inviteSubject
      ? "signin"
      : message.subject === changeSubject ? "verify" : "security",
    origin,
    address,
    token: message.unsubscribeToken,
    url,
  });
  // Private validation endpoint never calls the provider. Useful for a
  // configured preflight without sending any mail or exposing the payload.
  if(dry)return result(true,200);
  return await sendBudgetMail(env,message.to,message.subject,mail)
    ? result(true,200) : result(false,502,"provider-rejected");
}
export default {fetch:(req:Request,env:Env)=>deliver(req,env)};
