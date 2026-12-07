# Contributing to DoIT

Thanks for helping improve **DoIT**! Because `main` is a protected branch, direct pushes to `main` are blocked. Please follow this workflow when contributing.

## Branch & Pull Request Workflow

1. **Create a branch** from `main` (e.g. `feat/my-feature` or `fix/my-fix`).
2. **Make your changes** and verify all checks pass locally (see below).
3. **Open a Pull Request** targeting `main`. All status checks must pass before merging.
4. **Releases** are tagged on `main` (`vX.Y.Z`), which triggers the Windows and Linux release pipelines.

## Project Boundaries & Rules

- **OS isolation (`#[cfg(windows)]`):** Never place `#[cfg(windows)]` outside `src-tauri/src/platform/`. Keep platform-specific logic behind the `platform` module so Windows and Linux builds stay clean.
- **Registry components:** Do not modify files under `src/registry/default/`.
- **Design isolation:** Keep `src/markdown/` (`ILOVEMARKDOWN` mode) styles isolated from the Default theme (`src/styles/globals.css` and `src/platform/modern/modern.css`).
- **Local-first & zero telemetry:** DoIT stores plain `.md` files locally on disk with no accounts, analytics, or cloud databases.

## Required Checks Before Opening a PR

Run these from the repository root:

```bash
# Rust tests
cargo test --manifest-path src-tauri/Cargo.toml

# Frontend tests
npm test

# TypeScript + Vite production build
npm run build
```

You can also verify the Windows `cfg` guardrail:

```bash
grep -rn "cfg(windows)" src-tauri/src/
```

All matches must be inside `src-tauri/src/platform/`.
