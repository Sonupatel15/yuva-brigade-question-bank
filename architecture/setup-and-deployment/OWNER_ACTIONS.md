# Deployment owner checklist

- [ ] Start from the source ZIP or a clean checkout. Install from the included lockfile on Linux/WSL and keep local credentials and database files out of the release.
- [ ] Choose a `workers.dev` or custom-domain profile and verify the account and hostname.
- [ ] Provision separate D1 and R2 resources for each target; set IDs and origins in root `wrangler.json`.
- [ ] Back up the database and any logos. Verify a restore before upgrading an existing deployment.
- [ ] Configure the signing key and SMTP sender secrets. Set both Turnstile keys if enabling Turnstile.
- [ ] For a new environment only, bootstrap the administrator, change the initial password, and remove the bootstrap flag and secret.
- [ ] Run the configuration preflight and the Worker dry run before deployment. After deployment, confirm `/`, page deep links, `/api/v1/health`, actual mail delivery, and a representative import-to-exam workflow.
- [ ] Measure login, large imports, grading, and scheduled jobs on the intended Workers plan. Decide Free vs Paid from these measurements.
- [ ] Verify remaining plain passwords are handled before accepting real traffic.
- [ ] For CI deployment, configure protected environments, account/token secrets, and the explicit production enable switch only after staging passes.

See [Local and Cloudflare deployment](LOCAL_AND_CLOUDFLARE.md) for commands, provisioning, and rollback.
