# Loomind development

- Use pnpm 12.21.0 and the root `packageManager` / `engines` contract. Node 22.13+ is the baseline (`.nvmrc`); Node 24 and 26 are also supported. CI and deployment use major 22. The npm release workflow intentionally pins 24.22.3 for its publishing CLI.
- `packages/core` owns the headless model, commands, layouts and codecs; `packages/ai` owns streaming and AI actions; `packages/editor` owns the React editor. `apps/web` owns authentication, persistence and the Cloudflare Worker. Follow [packages/AGENTS.md](packages/AGENTS.md) for SDK changes and npm releases.
- Install with `pnpm install --frozen-lockfile`. Run `pnpm typecheck`, `pnpm test` and `pnpm build` for the full local gates. The web typecheck includes frontend, Worker and web tests.
- CI runs typecheck and tests before `pnpm run build:ci`. That script builds SDKs and web assets, then immediately packs those SDK outputs. It rejects new pack lifecycle work before skipping the existing build-only prepack hook. Keep public `build`, `prepack`, `pack:packages` and `test:packages` self-contained.
- For CI or packaging changes, also run `node --test scripts/build-ci.test.mjs scripts/npm-release.test.mjs`.
- `pnpm run test:packages` builds actual tarballs, installs them outside the workspace, builds the consumer and checks it in Chromium. CI calls the same consumer check after `build:ci` has freshly produced the tarballs. Keep exports, CSS, archive metadata and installed behavior checks intact.
- With Chromium and WebKit installed, `pnpm test:mobile` checks browser flows against fixtures and local Worker/D1. Tests do not establish production health.
- Production release controls and recovery procedures are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and `.github/workflows/deploy-production.yml`. Preserve its main-branch check, reusable CI gate, checked commit build, main/SHA recheck, recovery snapshot and post-deploy health checks.
- See [docs/ENGINEERING_VALIDATION.md](docs/ENGINEERING_VALIDATION.md) for build measurements and [docs/REVIEW_STATUS.md](docs/REVIEW_STATUS.md) before acting on historical review claims. Keep generated outputs and local tooling out of commits.
