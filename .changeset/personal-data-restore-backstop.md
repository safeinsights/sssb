---
'@sssb/cdk': patch
---

### Copies of people's data expire in the bucket

**Kind.** operator

**Action.** optional

**What changed.** `SssbApp`'s storage bucket expires objects under `personal-data/` after 8 days, the life of a copy of
a person's data plus its cleanup window, so a copy a database restore left without its row does not stay. The erasure
log under `personal-data-log/` is untouched. The rule changes the bucket in place.

**To adopt.** Nothing on `SssbApp`: the next deploy adds the rule. A deployment that brings its own bucket adds an
expiration rule on the prefix `personal-data/` after 8 days, and none on `personal-data-log/`.
