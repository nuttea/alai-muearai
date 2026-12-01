<!--
Tags: community, pull-request-template
Model: glm-5.4 (ZCode)
Related: CONTRIBUTING.md, SECURITY.md
-->

## What changed

<!-- What this does, and why. Link the issue if there is one. -->

## How I checked it

<!-- What you ran and what you looked at. -->

- [ ] `npx tsc --noEmit` passes
- [ ] `npx vitest run` passes
- [ ] `npm run build` passes
- [ ] `npx playwright test` passes (needed for any change to pages, styles or the sign-in flow)
- [ ] No personal data anywhere in this pull request: no VIN, plate, order number, recovery key, or unredacted screenshot, in code, fixtures or the description
- [ ] Dates are Bangkok calendar dates from `src/shared/clock.ts` (not the device or UTC date)
- [ ] User-facing text is in both Thai and English and follows the UI language
- [ ] Public statistics keep every privacy gate (medians only, at least 5 distinct claims, no free text)
