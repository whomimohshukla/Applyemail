# ApplyEmail logo mark

The ApplyEmail symbol is a single geometric mark: two rounded, interlocking
forms chase each other around a shared centre while a butter-gold dot holds the
middle — two parties, one opportunity, with intelligence at the core.

All files use a transparent background (except the opaque `apple-touch-icon.png`)
and have no gradients, filters, fonts or external dependencies.

## Files

| File | Use |
| --- | --- |
| `applyemail-mark.svg` | Primary mark for light surfaces — pine `#1E855B`, coral `#F55B43`, butter `#FCD571` |
| `applyemail-mark-on-dark.svg` | Mark for dark surfaces — sage-soft `#B1EECD`, coral-light `#F6715C`, butter `#FCD571` |
| `applyemail-mark-black.svg` | Solid black `#000000` |
| `applyemail-mark-white.svg` | Solid white `#FFFFFF` |
| `applyemail-mark-pine.svg` | Single-colour primary accent `#1E855B` |
| `applyemail-mark-coral.svg` | Single-colour accent `#F55B43` |
| `applyemail-mark-favicon.svg` | Simplified 32-unit favicon geometry tuned for 16×16 and 32×32 |

Also in `client/public/`:

- `favicon-16x16.png` and `favicon-32x32.png` — transparent PNG favicons
- `apple-touch-icon.png` — opaque 180×180 deep pine `#0E412F` app icon
- `logo-mark.svg` — copy of the primary mark for legacy references

## Palette source

Every colour comes from ApplyEmail's existing design tokens:

- Pine `#1E855B` / pine deep `#176849` / deep pine `#0E412F`
- Sage `#26A665` / sage soft `#B1EECD`
- Coral `#F55B43` / coral light `#F6715C`
- Butter `#FCD571`
- Paper `#FFFDFA` / oat `#F7F3EB` / ink `#17150F`

The React component in `client/src/components/Logo.tsx` renders the same paths
inline and switches to the dark-surface palette with `tone="light"`.
