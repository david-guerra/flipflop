## Agent skills

Before planning or changing product behavior, read [Product scope](docs/product-scope.md).

### Setup and checks

[Contributing](CONTRIBUTING.md) has the setup, the quick checks and the full checks. A new checkout needs the engine built before it can type-check. Run only one build or port-using suite at a time.

### Independent testing

For every implementation change, assign a separate test agent to verify the behavior. The test agent owns all new and changed tests, fixtures, and benchmark assertions. Derive expectations from the requirements and user workflows, reproduce regressions before the fix when possible, and verify the final result independently. The implementation agent may run tests but must leave test edits to the test agent.

### Issue tracker

Work is tracked in GitHub Issues. See [Issue tracker](docs/agents/issue-tracker.md).

### Triage labels

Use the five default triage roles. See [Triage labels](docs/agents/triage-labels.md).

### Domain docs

This repo uses a single domain glossary. See [Domain docs](docs/agents/domain.md).
