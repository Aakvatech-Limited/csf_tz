# CSF TZ backlog

## VFD-01 — Safe Pergamon provider initialization

**Status** — Implemented. Disposable-site validation pending.

- On a clean install or migration, create the missing Pergamon VFD Provider in Sandbox mode without requiring a production URL or any company credentials. New VFD Provider records default to Sandbox. The TotalVFD, VFDPlus and SimplifyVFD setup records retain their existing defaults.
- Repeated migrations preserve existing provider records, including renamed Pergamon providers and a record already using the name `Pergamon`. Keep the HTTPS and separate-host checks when configuring Pergamon for production.
- The [VFD Provider integration tests](csf_tz/vfd_providers/doctype/vfd_provider/test_vfd_provider.py) cover both setup hooks, migration retries, existing provider configurations, and explicit production activation without a URL. The [legacy provider setup tests](csf_tz/tests/test_default_vfd_providers.py) cover repeat registration and the seeded settings.
- Pending acceptance evidence includes a clean install on Frappe and ERPNext v16, migration from the PR base followed by a second migration, and a sandbox test receipt.

### Verify setup on a disposable site

1. Set up a supported Frappe v16 Bench with its required Python runtime and install ERPNext v16. Install CSF TZ from the PR revision on a fresh site. On a separate site with CSF TZ installed at the PR base, switch to the PR revision and run `bench --site <upgrade-site> migrate` twice.
2. As System Manager, open **VFD Provider** from Desk search and verify that the automatically created **Pergamon** record has Sandbox enabled. If the site already has a Pergamon provider, verify its configuration and endpoint attributes are preserved. If a different provider owns the name **Pergamon**, create a record with a distinct name and select **Pergamon VFD Settings**.
3. To verify first use, obtain sandbox credentials and the HTTPS test endpoint from Pergamon. The site administrator sets `pergamon_sandbox_url` in the site configuration if a custom sandbox URL is needed. A System Manager enters the credentials and start date in **Pergamon VFD Settings**, then selects the sandbox provider in **Company VFD Provider** for the test company. Submit a test invoice through the existing VFD flow and confirm that the receipt is returned by the sandbox. Run the integration tests with `bench --site <test-site> run-tests --module csf_tz.vfd_providers.doctype.vfd_provider.test_vfd_provider`.
4. To activate production, the site administrator configures `pergamon_production_url` with the provider-issued HTTPS endpoint on a hostname distinct from the sandbox. A System Manager installs the production credentials in the company settings before disabling Sandbox. If activation is rejected, correct the site configuration before retrying the save.
