import { ORDERS } from './shop.mjs'

const money = cents => `$${(cents / 100).toFixed(2)}`
const grace = ORDERS.find(order => order.customer === 'Grace Hopper')

/** The 6 real browser tasks of tnega's perception test (docs/eval/2026-12-14-browser-perception). */
export const TASKS = [
  { id: 'shop-checkout', prompt: base => `On the shop at ${base}/ add 2 Blue Mug and 1 Desk Lamp to the cart, then check out as Ada Lovelace (ada@example.com) with Express shipping, accepting the terms. Report the order code.`,
    check: (answer, shop) => answer.includes('ORD-4474-ADA') && shop.lastOrder?.code === 'ORD-4474-ADA' },
  { id: 'shop-settings', prompt: base => `On ${base}/settings turn on "Weekly digest" (Notifications) and set the time zone to America/Halifax, change nothing else, and save. Report the confirmation message.`,
    check: (_answer, shop) => shop.lastSettings?.digest === true && shop.lastSettings?.tz === 'America/Halifax' && shop.lastSettings?.count === 2 },
  { id: 'shop-orders', prompt: base => `On ${base}/orders find the order placed by Grace Hopper (exact spelling) and report its order number and total.`,
    check: answer => answer.includes(String(grace.id)) && answer.includes(money(grace.total)) },
  { id: 'wiki-cb', prompt: () => 'Start at https://en.wikipedia.org/wiki/Main_Page, search for the cumulonimbus cloud article with the site search, and report the cloud\'s abbreviation given in the article\'s infobox.', check: answer => /\bCb\b/.test(answer) },
  { id: 'py-join', prompt: () => 'Open https://docs.python.org/3/library/os.path.html and find what os.path.join does when one of the components is an absolute path. Quote the docs\' sentence.', check: answer => /(thrown away|discard|reset|ignored)/i.test(answer) },
  { id: 'mdn-details', prompt: () => 'Start at https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements, open the page for the <details> element from that list, and report which boolean attribute makes its contents visible.', check: answer => /\bopen\b/.test(answer) },
]

/** DeepSeek off-peak list prices per million tokens, applied to both arms alike. */
export function cost({ hit, miss, out }) {
  return (hit * 0.003 + miss * 0.15 + out * 0.6) / 1e6
}
