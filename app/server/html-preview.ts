import type { FastifyReply } from 'fastify';
import { previewScrollbarMessage } from '../shared/browser-control.ts';

// Game code runs in an opaque origin even when the preview URL is opened directly.
const policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const previewControls = Buffer.from(`\n<script>(() => {
  if (window.parent === window) return;
  const style = document.createElement('style');
  style.textContent = ':root, body { scrollbar-width: none !important; }';
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || data?.type !== ${JSON.stringify(previewScrollbarMessage)} || typeof data.hidden !== 'boolean') return;
    if (data.hidden) document.head.append(style);
    else style.remove();
  });
})()</script>`);

export function sendHtmlPreview(reply: FastifyReply, bytes: Buffer) {
  return reply.type('text/html; charset=utf-8')
    .header('Content-Security-Policy', policy)
    .header('Cache-Control', 'private, no-store')
    .header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), usb=()')
    .send(Buffer.concat([bytes, previewControls]));
}
