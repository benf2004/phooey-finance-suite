// The pinned identity build copies this file. Keep it dependency-free.
export const phooeySender = { name: "phooey!", email: "hello@notify.phooey.foo" } as const;

export function senderBinding(name: string, email: string) {
  if (!email || email.length > 254 || !/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(email))
    throw new Error("Configure a single, verified sending address.");
  return [{name, allowed_sender_addresses: [email]}];
}

// Budget and Finance templates store inline images as base64 with placeholder IDs.
type TemplateImage = Extract<EmailAttachment, { disposition: "inline" }> & { content: string };

export async function sendTransactional(
  binding: SendEmail | undefined,
  address: string | undefined,
  recipient: string,
  content: Pick<EmailMessageBuilder, "subject" | "html" | "text" | "headers"> & {
    attachments?: TemplateImage[];
  },
  logPrefix: string,
) {
  if (!binding || !address || !recipient || /[\r\n]/.test(recipient)) return false;
  try {
    // Give each part a unique Content-ID and let the binding encode the PNG bytes.
    let html = content.html;
    const attachments = content.attachments?.map((image) => {
      const contentId = crypto.randomUUID() + "@" + address.split("@")[1];
      html = html?.replaceAll(`src="cid:${image.contentId}"`, `src="cid:${contentId}"`);
      return {
        ...image,
        contentId,
        content: Uint8Array.from(atob(image.content), (char) => char.charCodeAt(0)),
      };
    });
    const result = await binding.send({
      ...content,
      html,
      attachments,
      from: {name: phooeySender.name, email: address},
      to: [recipient],
    });
    if (typeof result?.messageId === "string" && result.messageId.trim()) return true;
    console.error(logPrefix, "missing-message-id");
  } catch (error) {
    // Never log provider messages, sign-in codes, or addresses.
    const code = (error as {code?: unknown} | null)?.code;
    console.error(logPrefix, typeof code === "string" && /^E_[A-Z_]{1,64}$/.test(code) ? code : "binding-error");
  }
  return false;
}
