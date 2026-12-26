import {describe,expect,it} from "vitest";
import {financeIdentityEnvironment} from "../apps/account/hosted/melody/FinanceOrigin";
const finance="https://finance.phooey.foo",account="https://account.phooey.foo";
describe("Melody first-party origin compatibility",()=>{
 const env={AUTH_SERVER_URL:finance,ACCOUNT_AUTH_ORIGIN:account,COMPANY_LOGO_URL:finance+"/business/assets/phooey.svg",ENABLE_USER_ATTRIBUTE:true,DB:{test:true},KV:{test:true}};
 it.each([account, finance])("enables signup and userinfo profile fields on %s with a stale Worker config", origin => {
   const stale = { ...env, ENABLE_USER_ATTRIBUTE: false };
   for (const route of ["/identity/v1/authorize-account", "/oauth2/v1/userinfo"]) {
     const next = financeIdentityEnvironment(stale, origin + route);
     expect(next.ENABLE_USER_ATTRIBUTE).toBe(true);
     expect(next.AUTH_SERVER_URL).toBe(origin);
   }
   expect(stale.ENABLE_USER_ATTRIBUTE).toBe(false);
   expect(financeIdentityEnvironment(stale, "https://evil.example/")).toBe(stale);
 });
 it("sets exact account issuer and origin for the new browser route, preserving all existing bindings",()=>{
   const next=financeIdentityEnvironment(env,account+"/identity/v1/authorize-google");
   expect(next.AUTH_SERVER_URL).toBe(account);
   expect(next.COMPANY_LOGO_URL).toBe(account+"/business/assets/phooey.svg");
   expect(next.DB).toBe(env.DB);expect(next.KV).toBe(env.KV);
   expect(env.AUTH_SERVER_URL).toBe(finance);
 });
 it("preserves legacy issuer, internal identity service and arbitrary host rejection",()=>{
   for(const url of [finance+"/identity/v1/authorize-google","https://finance-internal.invalid/account",account+".attacker.example","http://account.phooey.foo","https://evil.example/"])expect(financeIdentityEnvironment(env,url)).toBe(env);
 });
 it("does not alter requests until the exact account origin is enabled",()=>{
   const disabled={...env,ACCOUNT_AUTH_ORIGIN:""};expect(financeIdentityEnvironment(disabled,account+"/")).toBe(disabled);
   const wrong={...env,ACCOUNT_AUTH_ORIGIN:"https://evil.example"};expect(financeIdentityEnvironment(wrong,"https://evil.example/")).toBe(wrong);
 });
});
