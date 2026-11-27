# ADR-0003: Password hashing behind a flag (Status: accepted)
`PASSWORD_HASHING_ENABLED` defaults to false (review decision). Stored values are self-describing (`plain$`, `$pbkdf2-sha256$i=..`, `$argon2id$v=19$m=..`);
verification never reads the flag. Argon2id and BLAKE2b are implemented in-tree (stdlib only) and verified against libargon2 vectors, so the Worker build has no
third-party crypto. On the Free plan prefer `PASSWORD_SCHEME=pbkdf2_sha256` with iterations tuned in M0. `qpctl passwords migrate` hashes all plain values.
