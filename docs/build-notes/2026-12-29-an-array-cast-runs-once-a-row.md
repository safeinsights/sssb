# A cast of an array parameter can run once for every row

2026-12-29 · `fix/data-api-whole-lists` · safeinsights/sssb#1355

`id = ANY ($1::text[]::uuid[])` looks like one cast. Postgres made it again for every row it looked at, since the cast from
text is not one it may work out ahead of the run. With 12,000 ids over 11,000 rows that was 41 seconds.
`id IN (SELECT named::uuid FROM unnest($1::text[]) AS named)` was no cure: under a nested loop the cast is made for every
pair of rows, and it took over 20. `= ANY (ARRAY(SELECT named::uuid FROM unnest($1::text[]) AS named))` makes it once,
whatever the plan, and took 0.1.

Both slow forms passed every test on what they answer. What caught them was a test at the size the code is written for,
with a time limit. A prototype had passed at that size too, with a plan that happened to be kind.
