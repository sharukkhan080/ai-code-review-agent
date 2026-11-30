# Security

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository (**Security → Report a vulnerability**) rather than a public issue.

## Threat model in brief

The reviewer reads untrusted input: diffs and pull request text written by anyone who can open a pull request.

| Risk | Mitigation |
| --- | --- |
| Prompt injection in code, comments or PR text | Instructions only in the system prompt; untrusted content inside random boundaries the content cannot predict or close; a pre-scan reports suspicious text as a finding; the model is given no tools |
| Fabricated or misplaced findings | Schema-constrained output, validated again with Zod; findings must anchor to an added line of a reviewed file |
| Unreviewed or stale comments reaching a PR | `review` never posts; approval is bound to a hash of the content; `publish` re-checks that the PR is open at the same head commit |
| Over-privileged tokens | Reviewing needs read access only; only `publish` needs `pull-requests: write`. The example workflow splits these into separate jobs |
| Secrets in logs and plans | API tokens are read from the environment and never written to logs or plans. Findings may quote code from the diff, so keep plan files wherever the code itself may go |
