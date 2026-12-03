# App UI fonts (self-hosted)

**On-disk home (source of truth):**  
`~/.local/share/fonts/ai-research-tool/`

`public/fonts/<Family>` are **symlinks** into that directory so Next can still serve `/fonts/...` while desktop apps see the same files via fontconfig (`fc-cache`).

Faces are registered in `src/app/profile-fonts.css` and listed in `src/lib/research/appFonts.ts` (Profiles detail Font select). **Plus Jakarta Sans is excluded** from the picker.

Preference keys:
- App-wide: `localStorage.research.appFont.v2` (default SUSE Mono)
- Profiles detail: `localStorage.research.profileDetailFont.v1`

After adding folders under `~/.local/share/fonts/ai-research-tool/`:

```bash
ln -sfn ~/.local/share/fonts/ai-research-tool/<Family> public/fonts/<Family>
fc-cache -fv ~/.local/share/fonts/ai-research-tool
# then add @font-face + APP_FONT_PRESETS entry
```
