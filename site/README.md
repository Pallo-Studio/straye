# straye.dev

The marketing site, served from `straye.dev` and `www.straye.dev` by Cloudflare Workers Static Assets (worker
`straye-site`). It is built from the **Straye · Landing** file in Pallo Canvas: the design is the source, not
hand-written pages.

```bash
cd site
bun install
bun run build     # export/ → src/pages (generated) → dist/
bun run deploy    # build, then wrangler deploy
```

## How it's built

1. `scripts/export.ts` exports every artboard of the canvas file as JSX with inline styles into `export/`, and
   `scripts/instances.ts` records the texts each component instance holds there (`export/instances.txt`). Both
   need a Pallo Canvas access key: `PALLO_KEY_FILE=<file> bun run export`. The exports are committed, so building
   doesn't need the key.
2. `scripts/assemble.ts` turns each export into a page module in `src/pages`. The canvas export writes components
   as empty stubs and instances without their overrides, so it fills each stub from the Components page and gives
   every instance the texts it has on the canvas (three plan cards stay Free, Pro and Agency).
3. `scripts/build.ts` renders each page to static HTML with both of its artboards, desktop and phone, and CSS
   shows the one that fits (phone below 1220 px). Buttons and nav items become links by their text (`LINKS`).
   A few things the export can't carry are fixed in its CSS: the phone nav and footer layout, and the plan cards'
   button styles.

4. `scripts/interact.ts` makes the drawn design work. The design draws its form fields as boxes with sample text, and
   writes out only the open FAQ answer, so this turns them into the real thing in the design's own styles:
   - FAQ items open and close (answers for the closed ones are in `FAQ_ANSWERS`);
   - the Pricing toggle switches between yearly and monthly prices;
   - the contact form has real fields and topic chips, and sends to `/api/contact`;
   - hello@ and security@ are mail links, and code blocks get a copy button;
   - the docs get a page per sidebar topic (`docs/*.md`, in sidebar order), search (Ctrl K), "On this page" links
     and Previous/Next.

The only code that runs on the server is `src/worker.ts`: `POST /api/contact` checks a message, rate-limits it per
address, and emails it to the team from hello@straye.dev through Cloudflare Email Service. Everything else is a
static file.

Routes: `/`, `/pricing`, `/self-host`, `/contact`, `/privacy`, `/terms`, `/licence`, `/changelog`, `/docs` and
`/docs/<topic>`, and `404.html` for anything else.
