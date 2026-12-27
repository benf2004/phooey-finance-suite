// Exercise the same popup and selection path as a pointer user.
export async function chooseOption(trigger, value) {
  if ((await trigger.getAttribute("aria-expanded")) !== "true")
    await trigger.click();
  const list = await trigger.getAttribute("aria-controls");
  await trigger
    .page()
    .locator(`[id="${list}"] [role="option"][data-value="${value}"]`)
    .click();
}
