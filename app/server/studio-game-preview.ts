import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { FastifyReply } from 'fastify';
import { sendLocalHtmlFrame, sendStudioGamePreview } from './html-preview.ts';

let controlScript: Promise<string> | undefined;

function previewScript() {
  if (controlScript) return controlScript;
  const load = createRequire(import.meta.url);
  controlScript = Promise.all([
    readFile(load.resolve('html2canvas/dist/html2canvas.js'), 'utf8'),
    readFile(new URL('./studio-game-control.js', import.meta.url), 'utf8'),
  ]).then(([renderer, control]) => {
    const { inspectLayout } = load('../desktop/browser-layout.cjs') as { inspectLayout: () => unknown };
    const { pickElement } = load('../desktop/browser-picker.cjs') as { pickElement: (label: string, cancelLabel: string) => unknown };
    const exportPoint = '    return html2canvas;';
    if (!renderer.includes(exportPoint)) throw new Error('Unsupported html2canvas release.');
    // Render the live DOM inside its sandbox. Cloning it into an iframe creates a different opaque origin.
    const liveRenderer = renderer.replace(exportPoint, `    return function renderLivePreview(element, options) {
        const bounds = new Bounds(scrollX, scrollY, innerWidth, innerHeight);
        const context = new Context({ logging: false, allowTaint: false, imageTimeout: 1800, useCORS: false }, bounds);
        const backgroundColor = parseBackgroundColor(context, element, options.backgroundColor);
        const root = parseTree(context, element);
        if (backgroundColor === root.styles.backgroundColor) root.styles.backgroundColor = COLORS.TRANSPARENT;
        return new CanvasRenderer(context, {
            x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height, scale: options.scale, backgroundColor,
        }).render(root);
    };`);
    return liveRenderer + '\n;' + control.replace('INSPECT_LAYOUT', () => inspectLayout.toString())
      .replace('PICK_ELEMENT', () => pickElement.toString());
  });
  return controlScript;
}

export async function studioGamePreview(reply: FastifyReply, bytes: Buffer, ancestors: string) {
  return sendStudioGamePreview(reply, bytes, await previewScript(), ancestors);
}

export async function studioLocalPreview(reply: FastifyReply, ancestors: string) {
  return sendLocalHtmlFrame(reply, await previewScript(), ancestors);
}
