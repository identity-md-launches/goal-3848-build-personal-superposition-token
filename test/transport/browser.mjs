// Runs the module in Chromium with every request intercepted. From the root: node test/transport/browser.mjs
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
const {chromium} = await import(process.env.IMD_PLAYWRIGHT || 'playwright')
const csp = (await readFile('site/index.html', 'utf8')).match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const requests = []
  await page.route('**/*', route => {
    const {pathname} = new URL(route.request().url())
    requests.push(pathname)
    if (pathname === '/') {
      return route.fulfill({contentType: 'text/html', body: '<!doctype html>', headers: {'content-security-policy': csp}})
    }
    return route.fulfill(pathname === '/lib/pack.js' ? {path: 'site/lib/pack.js'} : {status: 404})
  })
  await page.goto('https://site.test/')
  const [download, result] = await Promise.all([page.waitForEvent('download'), page.evaluate(async () => {
    const {pack, tour, home, wrap, unwrap} = await import('/lib/pack.js')
    const make = () => crypto.subtle.generateKey({name: 'X25519'}, false, ['deriveBits'])
    const [mine, other] = [await make(), await make()]
    const places = {a: [{ref: 'r1', addr: 'a1'}, {ref: 'no', addr: 'a1'}]}
    const {pack: p} = await tour(pack('holder', ['r1']), places, e => e.ref === 'r1')
    const w = await wrap(p, mine.publicKey)
    const opened = await unwrap(w, mine.privateKey)
    const failure = (value, key) => unwrap(value, key).then(() => 'opened', e => e.code)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(p)], {type: 'application/json'}))
    link.download = 'pack.json'
    link.click()
    return {
      same: JSON.stringify(opened) === JSON.stringify(p),
      entries: home(opened, ['r1']).entries,
      wrong: await failure(w, other.privateKey),
      zero: await failure({...w, eph: btoa('\0'.repeat(32))}, mine.privateKey)
    }
  })])
  assert.deepEqual(result, {
    same: true, entries: [{addr: 'a1', place: 'a', ref: 'r1', t: null}], wrong: 'UNOPENED', zero: 'MALFORMED'
  })
  assert.equal(JSON.parse(await readFile(await download.path(), 'utf8')).schema, 'bin:zkpack/v1')
  assert.deepEqual(requests.filter(x => x !== '/favicon.ico'), ['/', '/lib/pack.js'])
  // An insecure origin has no crypto.subtle.
  await page.goto('http://site.test/')
  assert.equal(await page.evaluate(async () => {
    const {pack, wrap} = await import('/lib/pack.js')
    return wrap(pack('h', []), btoa('x'.repeat(32))).then(() => 'wrapped', e => e.code)
  }), 'UNAVAILABLE')
  console.log('ok: Chromium ' + browser.version())
} finally {
  await browser.close()
}
