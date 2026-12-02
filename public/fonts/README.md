# App UI fonts (self-hosted)

Installed from Google Fonts / OFL downloads (2026-12-02):

| Family | Role |
|---|---|
| **Atkinson Hyperlegible Mono** | Default app UI + chat face |
| **Intel One Mono** | Alternate mono (zip label was Intel_One_Mono) |
| **SUSE Mono** | Alternate mono |
| **Maven Pro** | Proportional sans alternate |

Preference key: `localStorage.research.appFont.v1`  
Picker: Profiles / Dashboard header **Font** select; Chat ⚙ → **app ui font**.

Each folder keeps its `OFL.txt`. Variable TTFs are what `globals.css` loads; `static/` holds discrete weights if needed later.
