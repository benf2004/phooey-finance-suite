import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
const out = process.argv[2] || "dist";
const source = ["LICENSE", "README.md", "THIRD_PARTY_NOTICES.md", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "wrangler.jsonc", "worker-configuration.d.ts", "index.html", "src", "migrations", "public", "scripts", "tests", "docs"];
// Keep the standalone source offer buildable outside the monorepo.
const shared = [
  "packages/shared/Select.tsx",
  "packages/shared/select.css",
  "packages/shared/ProductHub.tsx",
  "packages/shared/Walkthrough.tsx",
  "packages/shared/walkthrough-state.ts",
  "packages/shared/walkthrough-spotlight.ts",
  "packages/shared/walkthrough-server.ts",
  "packages/shared/walkthrough.css",
  "packages/shared/product-hub.css",
  "packages/shared/watch-session.ts",
  "packages/shared/workspace-colors.css",
  "packages/shared/BusinessAvatar.tsx",
  "packages/shared/AccountBrand.tsx",
  "packages/shared/account-brand.css",
  "packages/shared/BetaBadge.tsx",
  "packages/shared/beta-badge.css",
  "packages/shared/avatar-color.ts",
  "packages/shared/business-avatar.css",
];
const root = existsSync(shared[0]) ? "." : "../..";
// Exclude existing Finder files and prevent macOS tar from creating new
// AppleDouble entries from the source files' extended attributes.
execFileSync("tar", ["--exclude=.DS_Store", "--exclude=._*", "-czf", out + "/source.tar.gz", ...source, "-C", root, ...shared], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});
copyFileSync("LICENSE", out + "/LICENSE.txt");
