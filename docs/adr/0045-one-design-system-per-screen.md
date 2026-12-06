# 0045. One design system for each kind of screen

- **Status:** Accepted (owner, 2026-12-06)
- **Date:** 2026-12-06

## Context

The owner's rule for every app: mockups first, set branding, and a UI and UX toolkit that the built app really uses
(2026-12-06). colors already had most of it, spread over several ADRs, but nothing said which file is the source of
the look. `tokens.css` claimed to be copied from a `tokens.json` that is not in the repo (and has fewer tokens than
`tokens.css`), and the TV app's colours live somewhere else again.

## Decision

colors has two kinds of screen, and each has exactly one place its look comes from.

- **The parents' page** (phones and computers): `server/app/static/admin/tokens.css` is the source of truth for
  colours (light and dark, ADR 0033), spacing, radii and type. `kt.css` holds the shared `kt-` components and uses only
  those tokens; `app.css` lays out screens with them. Loading, empty and error states follow ADR 0031.
- **The TV app**: `tv/.../ui/Theme.kt` (`object C` and the type scale) is the source, measured from a kids profile in
  the YouTube TV app as `docs/design/reference.md` records (ADR 0016). The TV deliberately does not use the parents'
  page tokens: it has to look like the screen the kids already know.
- **Brand** is shared and set by ADR 0038 (the name, the one-colour-per-letter wordmark, the icon).
- **Mockups come first** for a new screen or a big change to one. They are published as a design canvas and listed in
  `docs/design/mockups.md`. Their source files stay out of this public repo when they show the family (avatars,
  names), like the reference screenshots.

## Consequences

- A colour or size change is one edit in one file per kind of screen.
- The TV screens use only the names in `object C`: no colour is typed into a screen file (the last 15 moved into
  `Theme.kt` on 2026-12-06). A new shade gets a name there first.
- `tokens.css` no longer points to a file nobody can find.
- The two looks can drift apart in small ways (a red, a corner radius). That is accepted: matching the TV the kids
  know matters more than matching the parents' page.

## Alternatives

One token set for both, generated into CSS and Kotlin: more tooling for two small apps whose looks are meant to
differ. Committing the old `tokens.json`: it is a subset of what is built, so it would be a second, stale source.

## Where it lives

`server/app/static/admin/tokens.css`, `kt.css`, `app.css`; `tv/app/src/main/java/app/colors/tv/ui/Theme.kt`;
`docs/design/reference.md`, `docs/design/mockups.md`. ADRs 0016, 0025, 0031, 0033, 0038.
