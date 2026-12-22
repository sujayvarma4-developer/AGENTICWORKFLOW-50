// Reads public web pages as text. Addresses on this computer or the home
// network are refused, so a page cannot trick an agent into opening them.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

const privateNets = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) privateNets.addSubnet(address, bits, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
// Address forms that carry an ordinary IPv4 address inside them.
for (const [address, bits] of [['2002::', 16], ['2001::', 32]]) privateNets.addSubnet(address, bits, 'ipv6');

export function isPublic(address) {
  if (net.isIPv4(address)) return !privateNets.check(address, 'ipv4');
  return net.isIPv6(address) && publicV6.check(address, 'ipv6') && !privateNets.check(address, 'ipv6');
}

// The address is checked at the moment of connecting, so it cannot change in between.
function lookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error);
    if (!found.length || !found.every((entry) => isPublic(entry.address))) return done(new Error('That address is not on the public internet.'));
    if (options.all) done(null, found); else done(null, found[0].address, found[0].family);
  });
}

function get(url, signal) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublic(host)) return reject(new Error('That address is not on the public internet.'));
    const limit = AbortSignal.timeout(20000);
    const request = (url.protocol === 'https:' ? https : http).get(url, { lookup, signal: signal ? AbortSignal.any([signal, limit]) : limit, headers: { 'user-agent': 'web-reader/1.0', accept: 'text/html,text/plain,application/json;q=0.9' } }, (response) => {
      const parts = [];
      let size = 0;
      const finish = () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts).toString('utf8') });
      response.on('data', (part) => { parts.push(part); size += part.length; if (size > 1_500_000) { finish(); response.destroy(); } });
      response.on('end', finish);
      response.on('error', reject);
    });
    request.on('error', reject);
  });
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function pageText(html) {
  return html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (whole, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/[ \t\r\f]+/g, ' ')
    .replace(/ ?\n[\s]*/g, '\n')
    .trim();
}

async function readPage({ url, start = 0 }, { signal } = {}) {
  let current = new URL(url);
  for (let hop = 0; hop < 6; hop++) {
    if (!['http:', 'https:'].includes(current.protocol)) throw new Error('Only http and https pages can be read.');
    const page = await get(current, signal);
    if (page.status >= 300 && page.status < 400 && page.headers.location) { current = new URL(page.headers.location, current); continue; }
    if (page.status >= 400) throw new Error(`The page returned error ${page.status}.`);
    const type = page.headers['content-type'] ?? '';
    if (!/text|json|xml/i.test(type)) throw new Error(`This is not a text page (${type || 'unknown type'}).`);
    const text = /html/i.test(type) ? pageText(page.body) : page.body;
    const from = Math.max(0, Number(start) || 0);
    const part = text.slice(from, from + 3000);
    return `${current.href}\n${part}${text.length > from + 3000 ? `\n(more: use start ${from + 3000})` : ''}`;
  }
  throw new Error('The page redirects too many times.');
}

export default {
  tools: [{
    name: 'read_web_page',
    description: 'Read the text of a public web page.',
    parameters: { type: 'object', properties: { url: { type: 'string', description: 'Full https address' }, start: { type: 'integer', description: 'Character to start from' } }, required: ['url'] },
    run: readPage,
  }],
};
