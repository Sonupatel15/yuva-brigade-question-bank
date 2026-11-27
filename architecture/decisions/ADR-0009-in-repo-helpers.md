# ADR-0009: Small in-repo helpers instead of dependencies (Status: accepted)
To keep the Wasm build small and dependency-free: NFKC subset for dedup (full-width, compatibility spaces/ligatures, Indic composition), QR encoder,
XLSX reader/writer, router. Each is covered by tests or verified externally (QR decoded by OpenCV). Replace with libraries if needs grow.
