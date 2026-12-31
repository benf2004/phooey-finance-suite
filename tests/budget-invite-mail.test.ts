import {describe,it,expect,vi} from "vitest";
import {deliver} from "../deployment/budget-invite-mail/worker";
const url="https://budget-invite.internal.invalid/send";
const env={BUDGET_SENDER_ADDRESS:"noreply@example.test"};
const token="A".repeat(43);
const unsubscribeToken="bd".repeat(32);
const unsubscribe="https://budget.phooey.foo/api/unsubscribe?token="+unsubscribeToken;
const invite={unsubscribeToken,to:"fiction@example.test",subject:"Set up your Phooey Budget sign-in",expiresIn:86400,url:"https://account.phooey.foo/cloud/signup/budget-invite?token="+token};
const request=(body:unknown,where=url,method="POST")=>new Request(where,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
describe("private transactional Budget mail",()=>{
 it("delivers only the exact invitation to the verified address and portal link",async()=>{
  const send=vi.fn(async (_message: EmailMessageBuilder | EmailMessage)=>({messageId:"test"}));
  const result=await deliver(request(invite),{...env,BUDGET_EMAIL:{send}});
  expect(result.status).toBe(200);expect(await result.json()).toEqual({ok:true});
  const data=send.mock.calls[0][0] as EmailMessageBuilder;expect(data.to).toEqual(["fiction@example.test"]);expect(data.text).toContain(invite.url);expect(data.html).toContain(invite.url);expect(data.from).toEqual({name:"phooey!",email:"noreply@example.test"});
  const logo = data.attachments![0];
  expect(logo).toMatchObject({type:"image/png",disposition:"inline",content:expect.any(Uint8Array)});
  expect(logo.contentId).toMatch(/^[a-f0-9-]+@example\.test$/);
  expect(data.html).toContain(`src="cid:${logo.contentId}"`);
  for (const part of [data.text, data.html]) {
    expect(part).toContain(unsubscribe);
    expect(part).toContain("AI Prompt Genius LLC");
    expect(part).toContain("24 hours");
  }
  expect(data.headers).toMatchObject({
    "List-Unsubscribe": "<"+unsubscribe+">",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
 });
 it("accepts only the configured HTTPS account origin for an independent suite",async()=>{
  const send=vi.fn(async (_message: EmailMessageBuilder | EmailMessage)=>({messageId:"test"}));
  const settings={...env,BUDGET_EMAIL:{send},ACCOUNT_ORIGIN:"https://account.family.example", BUDGET_ORIGIN:"https://budget.family.example", BUDGET_MAIL_ADDRESS:"Example Operator, 1 Test Road, Fiction, UT 00000"};
  const local={...invite,url:invite.url.replace("account.phooey.foo","account.family.example")};
  for (const bad of [
    {...settings, ACCOUNT_ORIGIN: undefined},
    {...settings, BUDGET_ORIGIN: undefined},
    {...settings, BUDGET_ORIGIN: "https://budget.phooey.foo"},
    {...settings, BUDGET_ORIGIN: "http://budget.family.example"},
    {...settings, BUDGET_ORIGIN: "https://user@budget.family.example"},
    {...settings, BUDGET_ORIGIN: "https://budget.family.example/spoof"},
    {...settings, BUDGET_MAIL_ADDRESS: undefined},
  ]) {
    expect((await deliver(request(local),bad)).status).toBe(503);
  }
  expect((await deliver(request(local),settings)).status).toBe(200);
  const data = send.mock.calls[0][0] as EmailMessageBuilder;
  for (const part of [data.text, data.html]) {
    expect(part).toContain(settings.BUDGET_MAIL_ADDRESS);
    expect(part).toContain(settings.BUDGET_ORIGIN+"/api/unsubscribe?token="+unsubscribeToken);
    expect(part).not.toContain("phooey.foo");
  }
  expect((await deliver(request(invite),settings)).status).toBe(400);
  expect((await deliver(request(local),{...env,BUDGET_EMAIL:{send}})).status).toBe(400);
  const insecure={...local,url:local.url.replace("https:","http:")};
  expect((await deliver(request(insecure),{...settings,ACCOUNT_ORIGIN:"http://account.family.example"})).status).toBe(400);
  expect(send).toHaveBeenCalledTimes(1);
 });
 it("gives verification and previous-address notices optional-mail controls without disclosing sign-in links to the old address",async()=>{
  const send=vi.fn(async (_message: EmailMessageBuilder | EmailMessage)=>({messageId:"test"}));
  const changed={...invite,subject:"Verify your new Phooey Budget login",expiresIn:1800,url:"https://account.phooey.foo/cloud/signup/budget-email/accept?token="+token};
  expect((await deliver(request(changed),{...env,BUDGET_EMAIL:{send}})).status).toBe(200);
  expect((await deliver(request({unsubscribeToken,to:invite.to,subject:"Your Phooey Budget sign-in changed",notice:"Your Budget sign-in email was changed. If this wasn’t you, contact support."}),{...env,BUDGET_EMAIL:{send}})).status).toBe(200);
  const verification=send.mock.calls[0][0] as EmailMessageBuilder;
  const notice=send.mock.calls[1][0] as EmailMessageBuilder;
  for (const message of [verification, notice]) {
    for (const part of [message.text, message.html]) {
      expect(part).toContain(unsubscribe);
      expect(part).toContain("AI Prompt Genius LLC");
    }
    expect(message.headers?.["List-Unsubscribe"]).toBeUndefined();
  }
  expect(verification.text).toContain(changed.url);
  expect(verification.html).toContain("30 minutes");
  expect(notice.text).toContain("Your Budget sign-in email was changed.");
  expect(notice.text!.replace(unsubscribe,"")).not.toContain("https://");
  expect([...notice.html!.matchAll(/href="([^"]*)"/g)].map(m=>m[1])).toEqual([unsubscribe]);
 });
 it("rejects arbitrary paths/origins, query fields, extra fields, wrong expiry and hostile content before sending",async()=>{
  const send=vi.fn();
  for (const input of [undefined, "123", unsubscribeToken + "&extra=1", "F".repeat(64), unsubscribe]) {
    expect((await deliver(request({...invite,unsubscribeToken:input}),{...env,BUDGET_EMAIL:{send}})).status).toBe(400);
  }
  for(const body of [{...invite,url:invite.url.replace("account.phooey.foo","outside.example")},{...invite,url:invite.url+"&mail=x"},{...invite,url:invite.url+"#fragment"},{...invite,url:invite.url.replace("budget-invite","other")},{...invite,expiresIn:3},{...invite,html:"arbitrary"},{...invite,to:"victim@example.test\\nBcc: x@example.test"},{...invite,subject:"arbitrary"}]){
   expect((await deliver(request(body),{...env,BUDGET_EMAIL:{send}})).status).toBe(400);
  }
  expect((await deliver(request(invite,"https://account.phooey.foo/send"),{...env,BUDGET_EMAIL:{send}})).status).toBe(404);
  expect((await deliver(request(invite),{})).status).toBe(503);
  expect(send).not.toHaveBeenCalled();
 });
 it("normalizes provider failure without exposing response details",async()=>{
  const send=vi.fn().mockRejectedValue(new Error("private provider detail"));
  const log=vi.spyOn(console,"error").mockImplementation(()=>{});
  try {
    const result=await deliver(request(invite),{...env,BUDGET_EMAIL:{send}});
    expect(result.status).toBe(502);
    expect(await result.json()).toEqual({ok:false,reason:"provider-rejected"});
    expect(log.mock.calls).toEqual([["budget.email.rejected","binding-error"]]);
  } finally {log.mockRestore()}
 });
});

it("validates the private contract and binding configuration without sending",async()=>{
 const send=vi.fn();
 const configured={...env,BUDGET_EMAIL:{send}};
 const validation=await deliver(request(invite,"https://budget-invite.internal.invalid/validate"),configured);
 expect(validation.status).toBe(200);
 const probe=()=>new Request("https://budget-invite.internal.invalid/connectivity");
 expect(await (await deliver(probe(),configured)).json()).toEqual({ok:true});
 expect((await deliver(probe(),env)).status).toBe(503);
 expect((await deliver(probe(),{...configured,BUDGET_SENDER_ADDRESS:"bad"})).status).toBe(503);
 expect(send).not.toHaveBeenCalled();
});
