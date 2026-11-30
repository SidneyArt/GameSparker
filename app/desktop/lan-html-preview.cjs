const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { BlockList } = require('node:net');
const { networkInterfaces } = require('node:os');
const QRCode = require('qrcode');

const touchPlayStyle = Buffer.from(`
<style>
@media (any-pointer: coarse) {
  :root, :root * { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; }
  :root :is(input, textarea, [contenteditable]:not([contenteditable="false"]), [contenteditable]:not([contenteditable="false"]) *) {
    -webkit-user-select: text !important; user-select: text !important; -webkit-touch-callout: default !important;
  }
}
</style>`);

const privateIpv4 = new BlockList();
privateIpv4.addSubnet('10.0.0.0', 8);
privateIpv4.addSubnet('172.16.0.0', 12);
privateIpv4.addSubnet('192.168.0.0', 16);

function lanNetworks() {
  const networks = Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    entries.filter(entry => !entry.internal && entry.family === 'IPv4' && entry.cidr && privateIpv4.check(entry.address))
      .map(entry => ({ name, address: entry.address, prefix: Number(entry.cidr.split('/')[1]) })));
  const preferred = name => /^(?:wi-fi|wlan|ethernet|以太网)(?:\s|$)/i.test(name);
  return networks.sort((left, right) => Number(preferred(right.name)) - Number(preferred(left.name)));
}

async function startHtmlPreview(network, bytes, policy, permissions) {
  const page = Buffer.concat([bytes, touchPlayStyle]);
  const allowed = new BlockList();
  allowed.addSubnet(network.address, network.prefix);
  const path = '/play/' + randomBytes(16).toString('hex');
  let authority;
  const server = createServer({ headersTimeout: 5000, requestTimeout: 5000, keepAliveTimeout: 1000 }, (request, response) => {
    const { remoteAddress } = request.socket;
    if (request.headers.host !== authority || request.url !== path || !remoteAddress || !allowed.check(remoteAddress)) {
      response.writeHead(404, { 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': page.length,
      'Content-Security-Policy': policy,
      ...(permissions && { 'Permissions-Policy': permissions }),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : page);
  });
  function close() {
    server.close();
    server.closeAllConnections();
  }
  try {
    const listening = once(server, 'listening');
    server.listen({ host: network.address, port: 0, exclusive: true });
    await listening;
    authority = network.address + ':' + server.address().port;
    const url = 'http://' + authority + path;
    const qr = await QRCode.toDataURL(url, { margin: 4, scale: 7, errorCorrectionLevel: 'M' });
    server.on('error', close);
    return { url, qr, close };
  } catch {
    close();
    throw new Error('无法在所选网卡启动手机预览。');
  }
}

module.exports = { lanNetworks, startHtmlPreview };
