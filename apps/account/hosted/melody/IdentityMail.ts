import type { Context } from 'hono'
import { env } from 'hono/adapter'
import { errorConfig, messageConfig, typeConfig, variableConfig } from 'configs'
import { systemConfig } from 'configs/variable'
import { sendTransactional } from './phooey-mail'
import wordmark from './templates/financeWordmark.json'

export function checkEmailSetup(c: Context<typeConfig.Context>) {
  if (typeof c.env.PHOOEY_EMAIL?.send !== 'function' || !c.env.PHOOEY_SENDER_ADDRESS)
    throw new errorConfig.Forbidden(messageConfig.ConfigError.NoEmailSender)
}

// Only the rendered, escaped identity templates enter this function.
// Keep action URLs and leading zeroes in the alternative text part.
function plainText(html: string) {
  return html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<a\b[^>]*href="(https:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<\/?(?:br|p|div|h[1-6]|tr|td|strong)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
}

export async function sendEmail(c: Context<typeConfig.Context>, receiverEmail: string, subject: string, html: string) {
  const vars = env(c)
  const to = vars.ENVIRONMENT === variableConfig.DefaultEnvironment.Production || systemConfig.sendEmailToRealReceiverOnDev
    ? receiverEmail : vars.DEV_EMAIL_RECEIVER
  return sendTransactional(c.env.PHOOEY_EMAIL, c.env.PHOOEY_SENDER_ADDRESS, to, {
    subject, html, text: plainText(html),
    ...(html.includes('cid:' + wordmark.contentId) && {
      attachments: [{ ...wordmark, disposition: 'inline' as const }],
    }),
  }, 'identity.email.rejected')
}
