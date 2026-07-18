# kairn-ranking

The search-ranking implementation used by [Kairn](https://kairn.health), published so
that its central claim is **verifiable, not just stated**: placement is never sold,
and there is no input through which payment could influence ordering.

## What this is

A single pure module. No I/O, no clock reads, no randomness beyond a published
daily rotation seed. Given the same `(candidates, seed)`, anyone reproduces the
same ordering, byte for byte.

The pipeline (legal eligibility is a hard gate upstream of this package — a
provider not licensed for your state never reaches ranking):

1. **Availability gate** — full, paused, or stale-unconfirmed profiles are
   excluded from default search results.
2. **Match completeness** — the fraction of the searcher's requested facets the
   profile satisfies.
3. **Integrity score** — how recently availability was confirmed, blended with
   the provider's real measured response-time band.
4. **Proximity** — linear distance decay for in-person search; a neutral
   constant for telehealth.
5. **Seeded rotation** — a deterministic FNV-1a tiebreak among near-equal
   scores, keyed by the published daily seed, so equally-good profiles share
   the top spots fairly instead of one profile squatting on position #1.

When the searcher describes what they're looking for in their own words, a
semantic-relevance component (computed upstream, passed in as a plain number in
[0,1]) joins the blend — see `WEIGHTS_RELEVANCE`. The package stays pure: the
embedding is an input, never computed here.

## Verifying Kairn's ordering

The live parameters, spec version, and today's rotation seed are published at
[`https://kairn.health/api/ranking-version`](https://kairn.health/api/ranking-version).
`RANKING_SPEC_VERSION` in `src/index.ts` must match the `spec_version` served
there; the seed is just `YYYY-MM-DD:<market>` (`dailyRotationSeed`), so you can
recompute any candidate set's ordering with `rank()` from this repo.

## Development

```bash
npm install
npm test          # vitest — determinism, gating, weight properties
npm run typecheck
```

## License

[MIT](LICENSE)
