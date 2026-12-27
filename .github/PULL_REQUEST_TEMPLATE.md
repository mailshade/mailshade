<!-- markdownlint-disable MD041 MD013 MD033 -->
## Summary

<!-- 1–3 lines. What changes and why. Don't paste the diff. -->

## Test plan

<!-- Bulleted checklist of what you verified before opening the PR. -->

- [ ] `pnpm format && pnpm lint && pnpm compile`
- [ ] `pnpm test`
- [ ] `pnpm build && pnpm check:bundle`
- [ ] Manual / e2e check if user-visible (note browser + steps)

## Linked issue

<!-- `Fixes #123` to auto-close, or `Refs #123` for context-only links. -->

---

<sub>Hotfix? Open with [`?template=hotfix.md`](?template=hotfix.md) and read [`docs/hotfix-playbook.md`](../docs/hotfix-playbook.md) — the `hotfix` label triggers an extra CI gate that requires a new failing-then-passing test.</sub>
