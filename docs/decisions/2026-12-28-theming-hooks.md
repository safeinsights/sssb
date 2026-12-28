# Theming hooks: a main button variant, an initials fill, and the contrast check as a function

2026-12-28 · `feat/theming-hooks` · safeinsights/sssb#1247

**The issue's premise about sign-in was wrong.** It said the real sign-in form's main action has a fixed look. It is a
plain Mantine `<Button>`, with no variant or colour and never had one, so it already took the theme's primary colour.
The gap behind the report was that an app's own main buttons are not in the primary colour: they are a Mantine variant
its `variantColorResolver` paints, which SSSB's buttons had no way to take. So no default colour changes.

- **The variant is named on the theme**, `other.sssbMainButtonVariant`: a string in the identity seam's
  `themeOverride`, so it crosses from the server layout, reaches both hosts and both modes, and is read where the check
  reads it. A `ScreenLayout` option would have had to be set around every page, the sign-in pages included. Mantine's
  `components.Button.defaultProps.variant` would also repaint the app's other buttons that name no variant.
- **It reaches every SSSB button filled in the theme's colour**, not only sign-in and the page screens' `primaryButton`
  part, so an app does not get two kinds of main button. A test reads the kit's sources and fails a filled `Button`
  that takes neither. The Simulator, the tour and the demo fill are left alone: they are not the product.
- **The check judges the named variant in the colour the buttons take** (the primary, or a default `color` the theme
  gives `Button`) without being told in `themeVariants`, and fails one it cannot judge (no answer from the resolver, a gradient) rather than passing it over. A variant styled by CSS alone
  cannot be judged, so it cannot be named.
- **`classNames` and `styles` parts** newly reach only the main button of sign-in, the second-factor step, accepting
  an invitation and a refused sign-in, beside the page screens' buttons they reached already. The sections that are not parts yet stay so (safeinsights/sssb#695).
- **The initials stay white** and `other.sssbAvatar` sets the fill alone: a light fill fails the check. Flipping the
  text to black by the fill would make every fill pass and leave the check nothing to hold.
- **The fill is the user menu's**, its trigger and its header. The org switcher's initials, which draw the same row,
  stay neutral.
- **The initials are judged whether or not a fill is named**, since an override of the `dark` palette can make the
  default unreadable too.
- **Emails keep the primary colour**: their button is drawn from the theme's primary fill. An app draws its own
  notification emails with `notificationEmailHtml`; invitations keep SSSB's template.
