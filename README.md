# bio

Source of the hub at https://ziadtaham.github.io/bio/ - one page that puts the services, the live demos, the portfolio and the CV in one place.

## What is in here

- `index.html` - the hub itself.
- `v3/` - the current pages, one folder each: `facemark`, `github`, `open-source`, `position`, `proof`, `readme-audit`, `reels`, `study`, `validation`.
- `v2/`, `portfolio/`, `kits/`, `lp/` - earlier versions and the landing pages that other places still link to.
- `og-card.png` - the link preview image.

## How it is built

Static HTML with the CSS written into each page. No framework, no build step, no package manager, no server. GitHub Pages serves this folder exactly as it is committed.

## The rule these pages follow

Every claim on a page has to be checkable by a stranger: a repository, a commit, a live URL, or a file. Where something is a prototype or not yet verified, the page says so instead of implying otherwise.

## Running it

Open any `index.html` directly. Links between pages assume the folder is served at `/bio/`, which is how GitHub Pages serves it.
