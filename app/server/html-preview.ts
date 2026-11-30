import type { FastifyReply } from 'fastify';

const policy = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

function sendPreview(reply: FastifyReply, bytes: Buffer, ancestors: string, restriction: string) {
  return reply.type('text/html; charset=utf-8')
    .header('Content-Security-Policy', `${restriction}; ${policy}; frame-ancestors ${ancestors}`)
    .header('Cache-Control', 'private, no-store')
    .header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), usb=()')
    .send(bytes);
}

export function sendHtmlPreview(reply: FastifyReply, bytes: Buffer, hideScrollbars = false, ancestors = "'self'") {
  const body = hideScrollbars ? Buffer.concat([bytes, Buffer.from(
    '<style>:root, :root body { scrollbar-width: none !important; }</style>',
  )]) : bytes;
  // Game code runs in an opaque origin even when the preview URL is opened directly.
  return sendPreview(reply, body, ancestors, 'sandbox allow-scripts');
}

function controlMarkup(control: string, projectLinks = false) {
  return '<script data-html2canvas-ignore' + (projectLinks ? ' data-project-links' : '') + '>' + control.replace(/<\/script/gi, '<\\/script') + '</script>';
}

export function sendLocalHtmlFrame(reply: FastifyReply, control: string, ancestors: string) {
  // The trusted shell receives the file with an explicit target origin. User HTML runs in the inner sandbox.
  const injected = JSON.stringify(controlMarkup(control)).replaceAll('<', '\\u003c');
  const shell = `<!doctype html><meta charset="utf-8">
<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0;overflow:hidden}</style>
<iframe title="HTML" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
const preview = document.querySelector('iframe');
const control = ${injected};
let opened = false;
let ready = false;
addEventListener('message', event => {
  if (event.source !== parent || event.origin !== location.origin) return;
  const request = event.data;
  if (request?.type === 'gamesparker:local-html' && !opened
      && typeof request.html === 'string' && request.html.length <= 24 * 1024 ** 2) {
    opened = true;
    const offset = request.html.match(/^[\\s\\uFEFF]*<!doctype[^>]*>/i)?.[0].length ?? 0;
    preview.addEventListener('load', () => {
      ready = true;
      parent.postMessage({ type: 'gamesparker:local-html-ready' }, location.origin);
    }, { once: true });
    preview.srcdoc = request.html.slice(0, offset) + control + request.html.slice(offset);
  } else if (request?.type === 'gamesparker:studio-playtest' && event.ports.length === 1
      && ['screenshot', 'pickElement', 'previewDiagnostics'].includes(request.command?.action)) {
    if (!ready) { event.ports[0].close(); return; }
    if (request.command.action === 'pickElement') preview.focus();
    preview.contentWindow.postMessage(request, '*', event.ports);
  }
});
</script>`;
  return sendPreview(reply, Buffer.from(shell), ancestors, 'frame-src about:');
}

export function sendStudioGamePreview(reply: FastifyReply, bytes: Buffer, control: string, ancestors: string) {
  const html = bytes.toString('utf8');
  const offset = html.match(/^[\s\uFEFF]*<!doctype[^>]*>/i)?.[0].length ?? 0;
  return sendHtmlPreview(reply, Buffer.from(html.slice(0, offset) + controlMarkup(control, true) + html.slice(offset)), true, ancestors);
}
