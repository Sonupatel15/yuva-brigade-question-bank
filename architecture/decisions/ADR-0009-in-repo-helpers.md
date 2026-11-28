# ADR-0009: Preserve small format and normalization helpers

Keep the browser QR and XLSX helpers and the server's deduplication normalization compatible with existing files and hashes. Use Hono for API routing and standard crypto primitives for signing and PBKDF2. Use a library for legacy Argon2id verification rather than reimplementing the algorithm.
