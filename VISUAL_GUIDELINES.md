# phooey! web visual guidelines

Phooey helps people manage money at home and at work. A person moving from Budget to Finance or Invoicer should recognize the controls before reading the labels. The product name and accent tell them where they are. The numbers, the next step and the consequences of an action get the most attention.

Use Budget as the reference for density, alignment and navigation. Use Account as the reference for sign-in and settings. These guidelines cover web interfaces, including self-hosted entry screens. Marketing, native apps and customer invoice templates have their own layouts.

## Names and marks

- Use **phooey! budget**, **phooey! finance**, **phooey! invoicer** and **phooey! account** in brand treatments. Use Budget, Finance, Invoicer and Account in conversational text.
- Every sign-in page carries **phooey! account**, including product entry screens, signup, verification and recovery. Keep the product destination in a separate heading or action, such as “Sign in to Budget”. Use “Continue with phooey! account” for a handoff.
- Pair the original [wordmark](apps/finance/public/business/assets/phooey.svg) with a live lowercase product name. Preserve the lettering, aspect ratio and peach exclamation mark (`#e9997f`). Use the [dark asset](apps/finance/public/business/assets/phooey-dark.svg) on dark surfaces. Keep the whole link’s accessible name and browser title meaningful.
- In the hosted Account header, pair an 86px mark with a 21px name at weight 520, separated by 5px. At 520px and below use 73px, 18px and a 4px gap. Keep the name on the same line as the mark.

## Color

Start with the [shared workspace palette](packages/shared/workspace-colors.css). Use the same neutral surfaces across products. Give each product one accent for primary actions, the active navigation item, links and selected controls.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas behind content | `#f4f7fc` | `#101825` |
| Panel, menu and navigation surface | `#ffffff` | `#192333` |
| Headings, values and body text | `#152238` | `#e5eaf6` |
| Secondary labels and explanations | `#57667b` | `#b2bfd5` |
| Dividers | `#dfe5ee` | `#324055` |
| Budget blue | `#2056d9` | `#99b9ff` |
| Finance and Account plum | `#4b2948` | `#ffc2ab` |
| Invoicer terracotta | `#aa422a` | `#ffb39c` |

Use white text on the light-mode plum button and dark plum `#391e30` on its dark-mode peach counterpart. For a selected Account row or avatar, use the softer `#f3e7ee` or `#483342` fill. Product launch links can use the destination’s accent.

Reserve status colors for meaning. Pair an error with a message, a verified state with a label, and chart series with a legend and a table. A terracotta action in Invoicer still needs a separate warning and confirmation if it destroys data.

## Type and spacing

Use locally served **DM Sans** with a system sans-serif fallback. Align currency and date columns with tabular figures. Right-align amounts, identify the currency and keep currencies separate.

| Element | Starting point |
| --- | --- |
| Page title | 24–30px, weight 650, line height 1.18, tracking −0.04em |
| Group title | 17–18px, weight 640 |
| Rows and explanatory copy | 14–15px, line height 1.45–1.5 |
| Supporting labels | 12–13px, medium weight |
| Editable text on phones | At least 16px |

Use a 4px rhythm. Leave 4–8px between a label and its value, 12–16px between controls, and 24–32px between groups. Start with a 16px panel radius, a 10px control radius and a 1px divider. Use flat surfaces. Reserve elevation for a menu or dialog that overlaps the page.

## Build the screen around the task

**Workspace.** Keep the product switcher, navigation and user menu in predictable positions. Put filters beside the results they change. Use a single surface for a group of rows. Preserve invoice reading order, customer typography and PDF settings when changing the surrounding editor.

**Sign-in.** Keep one task in a centered column up to 456px wide with at least 16px side gutters. Give the user a clear heading, visible field labels, one primary submit action and easy access to recovery. Preserve provider marks, autofill, keyboard submission and passkey cancellation. Return the user to a usable form after a cancelled prompt.

**Account settings.** Align the header and content within 1040px. Group related settings in divided rows with the label and current state on the left and a specific action such as “Change” on the right. Keep plan details and product links together. At 800px and below stack the columns. Let long email addresses wrap. Explain the effect of signing out other devices before a security change.

**Dialogs and feedback.** Focus the first useful control, keep focus inside a modal and return it to the trigger on dismissal. Show errors beside the relevant field. Name destructive actions explicitly and separate them from routine edits. Keep motion brief and respect reduced motion.

## Implementation and review

- Prefer existing [shared components](packages/shared), including AccountBrand, ProductHub, BusinessAvatar, Select and ReportDatePicker. Keep product-specific actions in the product.
- The [Account theme](apps/finance/public/business/assets/account-theme.css) is linked by the gateway and bundled into the identity service by [the build script](scripts/deploy-melody.mjs). Change shared rules there. Keep settings layout in [account.css](apps/finance/public/business/assets/account.css) and provider form layout in [finance.css](apps/account/hosted/melody/finance.css).
- Review light and dark themes at 320px, 390px and desktop widths. Try long labels, empty values, errors, zoom and an open dialog. No page-wide horizontal scrolling.
- Tab through every action. Keep focus visible with a 2px outline and offset, aim for 44px touch targets and check contrast of at least 4.5 to 1 for normal text and 3 to 1 for large text and essential control boundaries.
- Check the full Account name visually and with accessible names. Test direct entry, product handoff, password reset, provider cancellation and return to the intended destination with disposable accounts.
