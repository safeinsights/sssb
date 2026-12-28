---
'@sssb/kit': minor
---

### SSSB's main buttons and user menu initials can take an app's brand

**Kind.** seam

**Action.** optional

**What changed.** Three theming hooks. The identity seam's `themeOverride` takes `other.sssbMainButtonVariant`, the
Mantine `variant` of SSSB's main buttons (sign-in, accepting an invitation, the page screens' and sections' filled
buttons), and `other.sssbAvatar`, the fill behind the user menu's initials. The contrast judgement of the
`theme-contrast` check is a function, `themeContrastFailures`, at `@sssb/kit/theme-contrast`. The `button` and
`primaryButton` parts of a `ScreenLayout` now also reach the main button of the sign-in form, its second-factor step,
accepting an invitation and a refused sign-in. With neither setting and no parts, every screen looks as before. The
`theme-contrast` check now judges the initials, so an override of Mantine's `dark` palette that left them unreadable
fails it.

**To adopt.** Nothing unless you want it. Where your main buttons are a variant of your own, name it in the identity
seam, and pass your `themeFunctions` to the conformance suite as before:

```ts
export const themeOverride = { other: { sssbMainButtonVariant: 'brand', sssbAvatar: 'grape.9' } }
```

To judge a brand outside a test, `themeContrastFailures(theme, { themeFunctions, themeVariants })` from
`@sssb/kit/theme-contrast` answers the pairs that fall short, `theme` being the one the app renders.

**Now deletable.** A CSS or `styles` override of the user menu's initials; CSS that repaints SSSB's buttons to copy a
variant of your own; a test-only wrapper that ran the contrast check from outside the suite.
