# AI model adapters (Phase 2)

Existing settings remain compatible. Configure `ai_fallback_models` via MCP manage_workers_ai configure (up to three Workers AI IDs, default empty). The classifier shares its timeout budget across candidates and stops on a valid classification, including explicit non-transactions. Override tests isolate the selected model unless a draft fallback list is explicitly supplied.

For live model discovery, set CF_ACCOUNT_ID and CF_AI_CATALOG_TOKEN via environment/secrets. Use an account-scoped token with minimum AI read permissions. Without credentials or on API failure, the MCP list_models action reports a local catalog and warning. Discovery does not prove inference access or model compatibility. Unknown models use the legacy chat adapter until tested. No secrets in source.

Gemma 4 disables thinking; Qwen 3.8 requests low reasoning effort. Both use modern completion token parameters. Live inference compatibility must be verified after deployment. System One classification/extraction APIs and durable inbound retry are not implemented in this phase.

When OpenAI-compatible failover is enabled and a Workers binding exists, reserve half the timeout for the Workers route. Modern chat requests explicitly disable output storage.

### Catalog troubleshooting
The catalog call uses a 15-second total deadline and manual redirects. MCP list_models returns a diagnostic containing a fixed error code, elapsed_ms, page, and optionally HTTP status and numeric Cloudflare API error codes. Raw exceptions, credentials, response bodies and request URLs are never included in diagnostics. A local fallback remains available when the live catalog fails. A short filtered page terminates pagination even if upstream total_count includes unfiltered models.
