# Fitting Room Everywhere

A Chrome extension that turns the whole web into one fitting room. Shop anywhere, press **Try on** on a
product photo, and see the piece on your own photo. Pieces from every shop gather on one rack, where you
can build an outfit from different stores and compare several pieces side by side, with prices.

Built for HackTheFashion Global'26 on the [Clothsy AI try-on API](https://clothsyai.fabricvton.com/docs/api/).
Track: Try-On Commerce.

## What it does

- **Try on from any shop.** A small button appears on product photos on any site. Right-click any image and
  choose *Try this on* as a fallback. The extension reads the product name and price from the page's
  structured data when the shop provides it.
- **Live mirror.** Press **Try on** and a small mirror docks in the corner of the shop page, showing you
  through the webcam with an outline of where to sit. Drag any other product photo from the page into it to
  switch pieces. Clothsy dresses pictures of you from the front and both sides, the extension cuts the clothes
  out of the results and bends them over your moving body at camera speed. Head and shoulders are enough, so
  it works sitting at a laptop. The video stays on your computer. It shows the front only: turn around and the
  piece fades out. Chrome asks for the camera once, in a tab that closes itself after *Allow*.
- **Outfits across stores.** Pick a top from one shop and trousers from another; the fitting room puts the
  first piece on your photo and every next piece on the previous result.
- **Side by side.** Pick up to four pieces and see them on you next to each other, with shop and price.
- **Your size, checked.** Type your size once. Each piece says whether it is in stock in your size, which
  sizes are left, and links the shop's size guide, read from the product page (schema.org variants or Shopify).
  Every look and outfit sums it up, such as *1 of 3 pieces not in your size*, before you buy and return.
- **Saved looks.** Every try-on stays on your computer, labelled as AI-generated, with links back to the shops.
- **Share a look.** One click copies a link to a small page with the try-on, the pieces and where to buy
  them. The link is unguessable, not indexed, and stops working the moment you press *Stop sharing*.
  Previews are never shared.
- **Ask friends.** From a side-by-side compare, one link opens a *Which one should I get?* page. Friends
  pick a look with one tap, without installing anything; the votes show up in your fitting room. One vote per
  browser, and you can close the poll at any time.
- **Buy the winner.** Once friends have a clear favourite, one button opens every piece of that look in its
  own shop, with the total and a warning if a piece is not in your size.

## How it uses the API

The Clothsy key lives only on the server (`worker/`, a Cloudflare Worker), never in the extension.

1. The extension fetches the garment photo itself and re-encodes it as a JPEG, because shops often serve
   WebP, AVIF or redirects that the API does not accept.
2. The server uploads the shopper's photo and the garment (`POST /images`, free) and caches the image ids.
3. It starts the try-on (`POST /tryons`) with the product title and `consent: true`, then polls `GET /tryons/{id}`.
4. The result bytes are stored as served, so the AI label in the file's metadata survives, and the same
   photo and garment pair is never charged twice: the pair's hash is both the cache key and the Idempotency-Key.
5. Live try-ons stop when the account is down to a reserve (`CREDIT_FLOOR`) and after a daily share per
   install (`PER_INSTALL_DAILY`). Cached results are always free.

Without a key the server runs in **preview mode**: everything works, and try-ons are clearly stamped previews.

## Run it

```bash
npm test                 # unit tests: detection, rack, server logic with a fake Clothsy
npm run dev              # local server on :8787 (preview mode) with a test shop at /shop/
npm run test:e2e         # Chromium with the extension: shop button, try-on, sizes, outfit, compare
npm run test:e2e:share   # sharing a look and a friends' poll, against a local stand-in for Clothsy
```

The mirror has its own check, which needs a recording of one person facing the camera:
`node tests/e2e/mirror.mjs camera.mjpeg`.

Load the extension: `chrome://extensions`, Developer mode, *Load unpacked*, pick the `extension/` folder.
An unpacked copy reloads itself when its files change, so there is no need to press reload while editing.
It talks to the hosted server at `https://fitting-room.pythonhack000.workers.dev`. To use your local
server instead, set `serverUrl` to `http://127.0.0.1:8787` and `appToken` to `dev-token` in `extension/config.js`.

Deploy the server: create the KV namespace (`npx wrangler kv namespace create CACHE`), put its id in
`wrangler.toml`, set the secrets (`npx wrangler secret put CLOTHSY_API_KEY`, `APP_TOKEN`), then
`npx wrangler deploy`, and point `extension/config.js` at the deployed URL.

## Privacy

Your photo and your looks are stored in the extension on your computer. The photo is sent only to the
Fitting Room server and Clothsy AI to make a try-on, and only after you confirm you are 18 or older and agree.
A look becomes visible to others only when you share it, and only to people who have the link.

## Licence

MIT. The mirror uses [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache-2.0) to find the body. Test images in `tests/fixtures` are drawn for this project.
