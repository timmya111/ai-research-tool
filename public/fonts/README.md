# App UI fonts (self-hosted on techno)

**Live serve path:** `public/fonts/<Family>/…` under the ai-research-tool tree on techno
(`/home/techno/Dev/webDev/ai-research-tool/public/fonts/`). Next serves these as `/fonts/...`.

Font files are **real directories on techno** (not symlinks to another host’s
`~/.local/share/fonts`). Sync from a workstation font cache with:

```bash
rsync -a --exclude SUSE_Mono/ --exclude Plus_Jakarta_Sans/ --exclude noto/ \
  ~/.local/share/fonts/ai-research-tool/ \
  techno:/home/techno/Dev/webDev/ai-research-tool/public/fonts/
```

Faces are registered in `src/app/profile-fonts.css` and listed in
`src/lib/research/appFonts.ts`.

- **Main app face (fixed):** Barlow (`--font-app` / `data-app-font="barlow"`)
- **Profiles dossier face (picker):** `localStorage.research.profileDetailFont.v1`
  (default Atkinson Hyperlegible Mono; chrome + left list stay on Barlow)

Preference keys:
- Profiles detail: `localStorage.research.profileDetailFont.v1`
