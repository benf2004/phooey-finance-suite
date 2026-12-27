# phooey! budget on Cloudflare

Follow the [self-hosting guide](https://github.com/benf2004/phooey-finance/blob/main/docs/self-hosted.md) for account setup, sign-in, backups and updates.

Cloudflare copies this folder into your Git account. The build downloads the public Phooey revision pinned in `build.sh` into the ignored `source/` directory. The deployment uses that release's Wrangler to apply D1 migrations and publish Budget with the resources in this repository's `wrangler.jsonc`. Keep both Worker secrets in Cloudflare.

To check the package without publishing, run `npm run build` and then `npm run wrangler -- deploy --dry-run`. Pushing to the connected production branch can deploy changes to your live household.
