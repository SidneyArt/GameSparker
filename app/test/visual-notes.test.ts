import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { AgentStage, turnPrompt } from '../server/agent-stage.ts';
import { FileObjects, sha256 } from '../server/files.ts';
import { noteInput, renderMarkedImage } from '../server/visual-annotations.ts';
import type { ReferenceSnapshot } from '../shared/contracts.ts';
import { annotationPrompt, markBadge, markBounds, maxMarkComment, resizeVisualMark, type VisualMark } from '../shared/visual-annotations.ts';

test('freehand, arrows and rectangles are bounded and cannot embed markup in the marked image', async () => {
  const marks: VisualMark[] = [
    { type: 'arrow',points: [{ x: .8,y: .3 },{ x: .2,y: .7 }] },
    { type: 'rect',points: [{ x: .9,y: .9 },{ x: .1,y: .1 }] },
    { type: 'pen',points: [{ x: .2,y: .1 },{ x: .3,y: .8 },{ x: .5,y: .4 }] },
  ];
  const data = await sharp({ create: { width: 50,height: 50,channels: 3,background: 'white' } }).png().toBuffer();
  const input = { width: 50,height: 50,source: 'V1',text: '',marks,image: 'data:image/png;base64,' + data.toString('base64') };
  assert(noteInput.safeParse(input).success);
  assert(!noteInput.safeParse({ ...input,marks: [{ type: 'pen',points: [{ x: -1,y: 2 }] }] }).success);
  assert(!noteInput.safeParse({ ...input,marks: [],text: '' }).success);
  assert.deepEqual(markBounds(marks[0]),{ left: .2,right: .8,top: .3,bottom: .7 });
  const marked = await renderMarkedImage(data,50,50,marks);
  const rgb = await sharp(marked).removeAlpha().raw().toBuffer();
  assert(rgb.some(v => v < 150));
  const label: VisualMark = { type: 'text',points: [{ x: .1,y: .1 }],text: 'A<&>' };
  assert(noteInput.safeParse({ ...input, marks: [label] }).success);
  assert(!noteInput.safeParse({ ...input, marks: [{ ...label, text: '  ' }] }).success);
  assert.match(annotationPrompt({ ...input, marks: [label] }), /10%,10%「A<&>」/);
  const renderedLabel = await renderMarkedImage(data,50,50,[label]);
  assert((await sharp(renderedLabel).removeAlpha().raw().toBuffer()).some(v => v < 150));

  const box: VisualMark = { type: 'rect', points: [{ x: .2,y: .5 }, { x: .8,y: .8 }], text: '框内 A<&>', color: '#1767ff' };
  const parsed = noteInput.parse({ ...input, marks: [box] });
  assert.deepEqual(parsed.marks, [box]);
  assert(!noteInput.safeParse({ ...input, marks: [{ ...box, color: 'red"/><path' }] }).success);
  assert.match(annotationPrompt(parsed), /20%,50% 至 80%,80%「框内 A<&>」/);
  const colored = await renderMarkedImage(data,50,50,[box]);
  const pixels = await sharp(colored).removeAlpha().raw().toBuffer();
  const sample = (25 * 50 + 25) * 3;
  assert.deepEqual([...pixels.subarray(sample, sample + 3)], [23,103,255]);

  const numbered: VisualMark = { ...marks[0], type: 'arrow', number: 3, comment: '圆角\n保留现有纹理' };
  const withNumber = noteInput.parse({ ...input, marks: [box, numbered] });
  assert.deepEqual(withNumber.marks, [box, numbered]);
  assert(!noteInput.safeParse({ ...input, marks: [{ ...numbered, comment: '长'.repeat(maxMarkComment + 1) }] }).success);
  assert.match(annotationPrompt(withNumber), /3\. 箭头 .+箭头指向 20%,70%「圆角\n保留现有纹理」/);
  const reordered = annotationPrompt({ ...input, marks: [{ ...numbered, number: 2 }, { ...box, number: 1 }] });
  assert.match(reordered, /1\. 矩形 [^\n]+\n2\. 箭头 /);
  const numberedPixels = await sharp(await renderMarkedImage(data, 50, 50, [numbered])).removeAlpha().raw().toBuffer();
  const badge = markBadge(numbered, 50, 50)!;
  // Sample the fill on both sides of the numeral, whose rasterization varies with the system font.
  for (const side of [-.6, .6]) {
    const x = Math.round(badge.x + badge.radius * side);
    const y = Math.round(badge.y);
    const offset = (y * 50 + x) * 3;
    const [red, green, blue] = numberedPixels.subarray(offset, offset + 3);
    assert(red >= 245 && green < 130 && blue < 130, `Expected red badge fill at ${x},${y}, got ${red},${green},${blue}`);
  }
});

test('model references send the pinned annotated view to vision and its arrow tip to text while preserving source bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(),'gs-annotation-'));
  try {
    const id = randomUUID(), noteId = randomUUID();
    const model = Buffer.from('asset fixture');
    const view = await sharp({ create: { width: 24,height: 24,channels: 3,background: 'red' } }).png().toBuffer();
    const files = new FileObjects(join(directory,'objects'));
    const version = { id,ordinal: 1,state: 'published' as const,filename: 'prop.glb',mime: 'model/gltf-binary',width: 0,height: 0,
      sha256: sha256(model),bytes: model.length,alpha: false,author: 'artist',note: '',baseId: null,createdAt: '',fileUrl: '/file' };
    await files.write(version,model);
    const ref: ReferenceSnapshot = { assetId: randomUUID(),versionId: id,name: 'prop',version,comments: [{
      id: randomUUID(),number: 1,text: 'round this edge',region: null,createdAt: '',resolved: false,author: 'artist',
      visual: { id: noteId,width: 24,height: 24,imageUrl: '/image',text: 'round this edge',source: 'frame 3',
        marks: [{ type: 'arrow',points: [{ x: 0,y: 0 },{ x: .9,y: .9 }] }] },
    }] };
    const stage = await AgentStage.prepare(directory,[ref],files,undefined,undefined,undefined,async note => {
      assert.equal(note.id,noteId); return view;
    });
    assert.equal((await stage.images())[0].mimeType,'image/jpeg');
    assert.deepEqual(await stage.source(id),model);
    const prompt = turnPrompt('edit',[ref],1);
    assert.match(prompt,/frame 3/);
    assert.match(prompt,/"tip":\{"x":0.9,"y":0.9\}/);
  } finally { await rm(directory,{ recursive: true,force: true }); }
});

test('rectangle handles resize the visible right and bottom edges of reversed corners', () => {
  const viewport = { width: 256, height: 128 };
  const mark: VisualMark = { type: 'rect', points: [{ x: .75, y: .125 }, { x: .25, y: .625 }],
    color: '#1767ff', number: 2, comment: 'Keep the caption', text: 'Box label' };
  assert.deepEqual(resizeVisualMark(mark, 'right', { x: .125, y: .25 }, viewport), {
    ...mark, points: [{ x: .875, y: .125 }, { x: .25, y: .625 }],
  });
  assert.deepEqual(resizeVisualMark(mark, 'bottom', { x: .25, y: .125 }, viewport), {
    ...mark, points: [{ x: .75, y: .125 }, { x: .25, y: .75 }],
  });
  const resized = resizeVisualMark(mark, 'corner', { x: 1, y: -1 }, viewport);
  assert.deepEqual(markBounds(resized), { left: .25, top: .125, right: 1, bottom: .15625 });
  assert.equal(resizeVisualMark(mark, 'bottom', { x: .25, y: 0 }, viewport), mark);
});

test('arrow endpoints move independently and stay inside the annotated frame', () => {
  const viewport = { width: 256, height: 128 };
  const mark: VisualMark = { type: 'arrow', points: [{ x: .25, y: .125 }, { x: .5, y: .75 }],
    number: 1, comment: 'Preserve this note' };
  assert.deepEqual(resizeVisualMark(mark, 'start', { x: -.5, y: .125 }, viewport), {
    ...mark, points: [{ x: 0, y: .25 }, mark.points[1]],
  });
  assert.deepEqual(resizeVisualMark(mark, 'end', { x: .75, y: -.25 }, viewport), {
    ...mark, points: [mark.points[0], { x: 1, y: .5 }],
  });
});

test('the pen handle scales proportionally around the top left, including single-axis strokes', () => {
  const viewport = { width: 256, height: 128 };
  const mark: VisualMark = { type: 'pen', points: [{ x: .25, y: .25 }, { x: .375, y: .375 }, { x: .5, y: .5 }],
    number: 4, color: '#ff5252', comment: 'Retain the stroke note' };
  assert.deepEqual(resizeVisualMark(mark, 'scale', { x: .25, y: .25 }, viewport), {
    ...mark, points: [{ x: .25, y: .25 }, { x: .5, y: .5 }, { x: .75, y: .75 }],
  });
  // Perpendicular screen-space movement does not scale a stroke in a wide frame.
  assert.equal(resizeVisualMark(mark, 'scale', { x: .25, y: -1 }, viewport), mark);
  assert.deepEqual(markBounds(resizeVisualMark(mark, 'scale', { x: 2, y: 2 }, viewport)),
    { left: .25, top: .25, right: 1, bottom: 1 });

  const horizontal: VisualMark = { type: 'pen', points: [{ x: .25, y: .875 }, { x: .5, y: .875 }] };
  assert.deepEqual(resizeVisualMark(horizontal, 'scale', { x: .25, y: 0 }, viewport).points,
    [{ x: .25, y: .875 }, { x: .75, y: .875 }]);
  const vertical: VisualMark = { type: 'pen', points: [{ x: .75, y: .25 }, { x: .75, y: .5 }] };
  assert.deepEqual(resizeVisualMark(vertical, 'scale', { x: 0, y: .25 }, viewport).points,
    [{ x: .75, y: .25 }, { x: .75, y: .75 }]);
  const dot: VisualMark = { type: 'pen', points: [mark.points[0], mark.points[0]] };
  assert.equal(resizeVisualMark(dot, 'scale', { x: .25, y: .25 }, viewport), dot);
});
