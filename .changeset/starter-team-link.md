---
'@sssb/create': patch
---

### The generated app's nav links to its team page

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's page frame shows a nav, `src/components/app-nav.tsx`, with links to the
dashboard and the team page, in both hosts. The nav takes each page's address from its host through `hrefFor`: the
protected layout's glue (`src/app/[locale]/(protected)/frame-glue.tsx`) gives server paths, and the static demo
(`src/demo-static/app.tsx`) gives hash routes. Its copy is a new catalog namespace, `nav`, in both locales and in
`APP_NAMESPACES` (`src/app-config/messages.ts`).

**To adopt.** To give your app the same nav, add a component of its links alone that takes `hrefFor`, and let your
frame wrap it in its `nav` element. Pass it as `nav` from your frame glue and to `DemoShell`:

```tsx
<AppNav hrefFor={(target) => `/${locale}/${target}`} />   // the frame glue
<AppNav hrefFor={(target) => `#/${target}`} />            // the static demo
```

Add its namespace to your catalogs and to `APP_NAMESPACES`.
