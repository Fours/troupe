# Troupe's brand

The logo and colours, chosen in the "Troupe logo exploration" design: the Orbit mark with the
wordmark in Geist Medium. The files are in [brand/](../brand/), which the demo site serves at its
root.

## The logo

| File | What it's for |
| --- | --- |
| `troupe-logo.svg` | The lockup on light backgrounds: the README, the site bar's drawing |
| `troupe-logo-dark.svg` | The lockup on dark backgrounds |
| `troupe-mark.svg` | The mark alone, 32 px and up |
| `favicon.svg` | The mark drawn for 16 to 24 px: a heavier orbit, bigger dots and no trail. Ink on a light tab strip, paper on a dark one |
| `troupe-app-icon.svg`, `troupe-app-icon.png` | The mark in paper on an ink square, for avatars (512 px) |
| `apple-touch-icon.png` | The same, 180 px and square, since iOS rounds the corners itself |

The wordmark is outlined, so nothing needs Geist to draw it: Geist Medium at 90 px, tracked
−0.04em, 20 px from a 96 px mark. Geist is under the SIL Open Font Licence. The site bar draws the
same paths inline ([Logo.tsx](../demo/src/site/Logo.tsx)) so they take the page's ink in dark mode,
and Backstage's standalone page inlines the favicon, so the package ships no image.
`test/demo/logo.test.ts` checks the copies match the files.

## Colours

| Name | Hex | Use |
| --- | --- | --- |
| Ink | `#0F1115` | Text on light; the background in dark mode |
| Paper | `#F5F4EF` | Text in dark mode; code blocks on light |
| Signal | `#FF5A36` | The brand colour: the mark's message, chart bars, links and outlines in dark mode (6.1:1 on ink) |
| Signal, deep | `#C2410C` | Links, outlines and accent text on white (5.2:1), where signal is too light (3.1:1) |
| Signal, button | `#D33A17` | Button fills, with white text at weight 500 (4.8:1): signal's hue, darkened just enough for AA |

Signal is for things you press and the brand. It stays clear of the colours that mean something:
failure red (`#B3261E`), restarting and warnings (`#A16207`, yellower than signal), the Rehearsal
drawing's fault colours, and the cluster's node colours, where node-2 moved from orange to magenta
(`#B52E72`) so it can't be read as a button. On the Rehearsal page the scrubber is in ink, since it
sits under the database's orange faults.
