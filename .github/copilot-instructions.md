# SigRank contribution instructions

- Use the setup and quality checks in [CONTRIBUTING.md](../CONTRIBUTING.md). Use the Node version in [.nvmrc](../.nvmrc) and start with local mock data.
- Use the [Developer Portal](https://signalaf.com/developers), [OpenAPI contract](https://signalaf.com/openapi.json), and [authentication guide](https://signalaf.com/auth.md) for public interfaces. Add or update relevant contract tests when changing an interface.
- Use the [SigRank Standard](https://signalaf.com/standard) and the canonical tests for measurement changes. Describe metrics as observable usage and operating patterns. They do not establish task correctness or work quality.
- Exercise integrations with synthetic data or anonymous read endpoints. Do not send test submissions or contact messages to production.
- Before proposing a change, run TypeScript, the canonical tests, and the affected unit or UI suite. Include verification commands and results in the change summary.
