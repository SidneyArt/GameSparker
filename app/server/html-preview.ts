import type { FastifyReply } from 'fastify';

// Game code runs in an opaque origin even when the preview URL is opened directly.
const policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

export function sendHtmlPreview(reply: FastifyReply, bytes: Buffer, hideScrollbars = false) {
  const body = hideScrollbars ? Buffer.concat([bytes, Buffer.from(
    '<style>:root, :root body { scrollbar-width: none !important; }</style>',
  )]) : bytes;
  return reply.type('text/html; charset=utf-8')
    .header('Content-Security-Policy', policy)
    .header('Cache-Control', 'private, no-store')
    .header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), usb=()')
    .send(body);
}
