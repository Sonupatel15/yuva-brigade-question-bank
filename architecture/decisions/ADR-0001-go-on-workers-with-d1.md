# ADR-0001: Go on Workers with D1 (Status: proposed, pending M0)
Business logic depends only on `store.DB` (database/sql + optional native batch), `service.Files`, `mail.Transport` and a clock.
`cmd/worker` is the only package importing workers-go. The same code runs natively (`cmd/server`) with SQLite, which is what was tested.
M0 must confirm: Wasm build, D1 driver, batch via `env.DB.batch`, CPU per request on Free, sockets for SMTP. Fallbacks: TinyGo, Workers Paid, or native container.
