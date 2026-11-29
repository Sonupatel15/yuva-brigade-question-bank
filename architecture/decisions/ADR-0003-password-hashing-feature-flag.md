# ADR-0003: Password hashing behind a flag (Status: accepted)
`PASSWORD_HASHING_ENABLED` defaults to false (review decision). Stored values are self-describing (`plain$`, `$pbkdf2-sha256$i=..`, `$argon2id$v=19$m=..`);
verification never reads the flag. Argon2id and BLAKE2b are implemented in-tree (stdlib only) and verified against libargon2 vectors, so the Worker build has no
unsupported formats. The TypeScript API verifies the existing Argon2id and PBKDF2 encodings. Deployed profiles use PBKDF2-SHA256; measure login CPU on the target plan. `pnpm cli passwords migrate` hashes remaining plain values in the local SQLite database.
