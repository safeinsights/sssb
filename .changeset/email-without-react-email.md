---
'@sssb/kit': patch
---

### SSSB's emails no longer need react-email, whose packages held six open security alerts

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit` renders its emails itself, and no longer depends on `@react-email/components` or
`@react-email/render`, which brought in `domutils` 3 with six open advisories. What each of SSSB's emails looks like and
says is the same. `react-dom` and `@types/react-dom`, which every app on Next already has, are now peers of the kit. A
template of your own sent through `sendTemplate` (`@sssb/kit/email/send`) is read into plain text by the kit: the same
text for what React renders, but a table marked `data-text-format="dataTable"` is no longer lined up in columns, and an
`ol` is numbered in digits whatever its `type`. Markup you set with `dangerouslySetInnerHTML` is read as written: close
its tags, and write a character rather than an uncommon named entity (`&eacute;` stays `&eacute;` in the text part).

**To adopt.** If your own code imports a `@react-email` package, name it in your own `package.json`. Then take the old one
out of your lockfile: pnpm keeps it there after the upgrade as an optional peer of `posthog-node`, and the alerts with it.
Skip this if you use `@react-email/render` yourself. Add this to `pnpm-workspace.yaml`, run `pnpm install`, take it out,
and run `pnpm install` again:

```yaml
overrides:
    '@react-email/render': '-'
```

`pnpm why domutils -r` then prints nothing, unless something else of yours uses it.

**Now deletable.** An override or an alert dismissal you keep for `domutils`, `htmlparser2` or `html-to-text`.
