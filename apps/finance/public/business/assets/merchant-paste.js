// Replace the whole suggestion on URL paste. The server also normalizes and
// validates every submitted value, including submissions without JavaScript.
document.addEventListener("paste", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.name !== "domain") return;
  const text = event.clipboardData?.getData("text/plain").trim();
  if (!text || /[\\\u0000-\u001f]/.test(text)) return;
  const bare = text.replace(/^(?:https?:)?\/\//i, "");
  if (/^[/?#]/.test(bare) || bare.split(/[/?#]/, 1)[0].includes("@")) return;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : "https://" + bare);
    const domain = url.hostname.replace(/\.$/, "").replace(/^www\./, "");
    if (url.port || url.username || url.password || !domain.includes("."))
      return;
    event.preventDefault();
    input.value = domain;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  } catch {
    // Leave unrecognized text available for correction.
  }
});
