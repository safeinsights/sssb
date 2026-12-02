---
'@sssb/cdk': patch
---

### Copies of people's data expire in the bucket

**Kind.** operator

**Action.** optional

**What changed.** `SssbApp`'s storage bucket expires objects under `personal-data/` after 8 days, the life of a copy of
a person's data plus its cleanup window, so a copy a database restore left without its row does not stay. The erasure
log under `personal-data-log/` is untouched. The rule changes the bucket in place. CloudFormation now owns the bucket's
lifecycle configuration: the deploy that adds this rule replaces whatever rules the bucket had (S3's
`PutBucketLifecycleConfiguration` replaces a bucket's configuration whole), so a rule added by hand outside the stack
is lost: add it in the stack instead, with `addLifecycleRule` on the construct's `storageBucket`.

**To adopt.** A deploy replaces any lifecycle rule added to the bucket by hand: move such a rule into the stack first.
Otherwise nothing on `SssbApp`: the next deploy adds the rule. A deployment that brings its own bucket adds an
expiration rule on the prefix `personal-data/` after 8 days, and none on `personal-data-log/`.
