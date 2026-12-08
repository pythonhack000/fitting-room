// Polls: "which one should I get?" Two to four real looks on one link; friends vote with a plain form.
// Votes live inside the poll record, one per browser (a cookie), so changing your mind moves your vote.
import { KEY_RE, SHARE_ID_RE, cleanItems, escapeHtml, pieceRows } from './share.js'

export const MIN_OPTIONS = 2, MAX_OPTIONS = 4
export const VOTER_COOKIE = 'fr_voter'
const LETTERS = 'ABCD'

/** Validates a poll request: 2 to 4 looks, each a stored result key with its pieces. */
export function parsePoll(body) {
  const options = Array.isArray(body?.options) ? body.options : []
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) return { ok: false, error: `Pick ${MIN_OPTIONS} to ${MAX_OPTIONS} looks.` }
  if (!options.every((o) => KEY_RE.test(o?.key || ''))) return { ok: false, error: 'Every option has to be a saved try-on.' }
  if (new Set(options.map((o) => o.key)).size !== options.length) return { ok: false, error: 'Every look can be in a poll once.' }
  return { ok: true, value: options.map((o) => ({ key: o.key, items: cleanItems(o.items) })) }
}

/** Counts per option, from the { voter: choice } map. */
export const tally = (poll) => poll.options.map((_, i) => Object.values(poll.votes).filter((c) => c === i).length)

/** The voter id from the request's cookie, if it carries a well-formed one. */
export function voterFrom(cookieHeader) {
  const m = (cookieHeader || '').match(new RegExp(`(?:^|;\\s*)${VOTER_COOKIE}=([A-Za-z0-9_-]{22})(?:;|$)`))
  return m && SHARE_ID_RE.test(m[1]) ? m[1] : null
}

/**
 * Records a vote and returns the new poll, or a refusal. A new voter from a network that has already cast
 * `perNetwork` votes is refused; a voter changing their pick is never refused.
 */
export function castVote(poll, { voter, choice, network, perNetwork }) {
  if (!Number.isInteger(choice) || choice < 0 || choice >= poll.options.length) return { ok: false, status: 400, code: 'BAD_CHOICE', error: 'Pick one of the looks.' }
  const returning = Object.hasOwn(poll.votes, voter)
  const used = poll.networks[network] || 0
  if (!returning && used >= perNetwork) return { ok: false, status: 429, code: 'VOTE_LIMIT', error: 'Enough votes from this network for this poll.' }
  return {
    ok: true,
    poll: { ...poll, votes: { ...poll.votes, [voter]: choice }, networks: returning ? poll.networks : { ...poll.networks, [network]: used + 1 } },
  }
}

const plural = (n) => `${n} ${n === 1 ? 'vote' : 'votes'}`

/** The public poll page. A form per look posts the vote back to the same URL; no scripts. */
export function pollPage({ origin, id, poll, voter }) {
  const mine = voter && Object.hasOwn(poll.votes, voter) ? poll.votes[voter] : null
  const counts = tally(poll)
  const cards = poll.options.map((o, i) => {
    const names = o.items.map((x) => x.title).join(' and ')
    const action = mine === i
      ? '<p class="pick">Your pick</p>'
      : `<form method="post"><button name="choice" value="${i}">${mine === null ? 'This one' : 'Switch to this one'}</button></form>`
    return `<figure>
<img src="${escapeHtml(`${origin}/p/${id}/${i}/image`)}" alt="${escapeHtml(`Look ${LETTERS[i]}: AI-generated try-on of ${names}`)}">
<figcaption><p class="head"><b>${LETTERS[i]}</b>${mine === null ? '' : `<span class="count">${plural(counts[i])}</span>`}</p><ul>${pieceRows(o.items)}</ul>${action}</figcaption>
</figure>`
  }).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Which one should I get?</title>
<meta name="robots" content="noindex">
<meta property="og:title" content="Which one should I get?">
<meta property="og:description" content="Pick one of ${poll.options.length} looks. AI-generated try-ons; real fit may differ.">
<meta property="og:image" content="${escapeHtml(`${origin}/p/${id}/0/image`)}">
<meta name="twitter:card" content="summary_large_image">
<style>
:root{--paper:#faf9f7;--ink:#141414;--ink2:#6b6965;--ink3:#a3a09b;--line:rgba(20,20,20,.08);color:var(--ink);background:var(--paper);font:15px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
@media (prefers-color-scheme:dark){:root{--paper:#121211;--ink:#f2f1ee;--ink2:#9c9a95;--ink3:#64625e;--line:rgba(242,241,238,.09)}}
*{box-sizing:border-box;margin:0}body{background:var(--paper);padding:32px 16px}
main{max-width:720px;margin:0 auto;display:grid;gap:20px}h1{font-size:20px;font-weight:500;letter-spacing:-.01em}
.ai{font-size:12px;color:var(--ink3)}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:20px 12px}
img{display:block;width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:4px;background:var(--line)}
figcaption{padding-top:8px;display:grid;gap:6px}figcaption b{font-weight:500}.head{display:flex;justify-content:space-between;align-items:baseline}.count{color:var(--ink2);font-size:13px;font-variant-numeric:tabular-nums}
ul{list-style:none;padding:0;display:grid;gap:2px;font-size:13px}a{color:var(--ink);text-underline-offset:3px}li span{color:var(--ink3)}
button{all:unset;cursor:pointer;justify-self:start;background:var(--ink);color:var(--paper);font-size:13px;font-weight:500;padding:8px 16px;border-radius:999px}
button:focus-visible{outline:1.5px solid var(--ink);outline-offset:3px}.pick{font-size:13px;font-weight:500}
footer{font-size:12px;color:var(--ink3)}
</style></head>
<body><main>
<h1>Which one should I get?</h1>
<p class="ai">AI-generated try-ons · real fit may differ${mine === null ? ' · votes show after you pick' : ''}</p>
<div class="grid">${cards}</div>
<footer>Made with Fitting Room, a browser extension for trying clothes on from any shop.</footer>
</main></body></html>`
}
