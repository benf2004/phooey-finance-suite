import { expect } from "@playwright/test";

export async function checkBetaBadge(page) {
  const badge = page.getByRole("link", { name: "Send beta feedback" });
  await expect(badge).toBeInViewport({ ratio: 1 });
  await expect(badge).toHaveAttribute(
    "href",
    "https://docs.google.com/forms/d/e/1FAIpQLSeSMRoBDJnEvK1ja3SUndVBoutP8-qnSYdkMKuOM5oVyZiVkA/viewform?usp=header",
  );
  await expect(badge).toHaveAttribute("target", "_blank");
  await expect(badge).toHaveAttribute("rel", "noopener noreferrer");
}
