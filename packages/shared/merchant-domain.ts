import { publicDomain } from "../merchant-icons/domain";

// Keep subdomains such as an individual merchant's hosted storefront.
// Paths, tracking parameters and fragments never enter the directory.
export function merchantDomain(input: string) {
  const value = input.trim();
  if (!value || value.length > 8192 || /[\\\u0000-\u001f]/.test(value))
    return "";
  const bare = value.replace(/^(?:https?:)?\/\//i, "");
  if (!bare || /^[/?#]/.test(bare) || bare.split(/[/?#]/, 1)[0].includes("@"))
    return "";
  // JavaScriptCore runs the local Budget preview without browser globals.
  // Accept ordinary ASCII hosts there. The Worker rechecks the same input.
  if (typeof URL === "undefined") {
    const host = bare
      .split(/[/?#]/, 1)[0]
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, "");
    return publicDomain(host) ? host : "";
  }
  try {
    const url = new URL(
      /^https?:\/\//i.test(value) ? value : "https://" + bare,
    );
    if (url.port || url.username || url.password) return "";
    const host = url.hostname.replace(/\.$/, "").replace(/^www\./, "");
    return publicDomain(host) ? host : "";
  } catch {
    return "";
  }
}
