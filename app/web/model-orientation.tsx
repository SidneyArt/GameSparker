import { uiText } from './language.ts';
import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { Spherical, Vector3 } from 'three';
import type { ModelScene } from './model-scene.ts';
import { Icon } from './workspace-chrome.tsx';

const half = 21;
const ringRadius = 35;
const ringHeight = 25;
const dragSpeed = .012;
const ringSpeed = Math.PI * 2 / 250;
const axes = [
  { name: 'right', label: '右', normal: new Vector3(1, 0, 0) },
  { name: 'left', label: '左', normal: new Vector3(-1, 0, 0) },
  { name: 'top', label: '上', normal: new Vector3(0, 1, 0) },
  { name: 'bottom', label: '下', normal: new Vector3(0, -1, 0) },
  { name: 'front', label: '前', normal: new Vector3(0, 0, 1) },
  { name: 'back', label: '后', normal: new Vector3(0, 0, -1) },
].map(axis => {
  const { x, y, z } = axis.normal;
  const right = y ? new Vector3(1, 0, 0) : new Vector3(z, 0, -x);
  const down = right.clone().cross(axis.normal);
  return { ...axis, right, down, light: .65 - x * .14 + y * .18 + z * .08 };
});

function rectangle(center: Vector3, right: Vector3, down: Vector3) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) =>
    center.clone().addScaledVector(right, x).addScaledVector(down, y));
}

function box(center: Vector3, extent: Vector3) {
  return axes.map(axis => {
    const origin = center.clone().add(axis.normal.clone().multiply(extent));
    return { ...axis, vertices: rectangle(origin, axis.right.clone().multiply(extent), axis.down.clone().multiply(extent)) };
  });
}

const faces = box(new Vector3(), new Vector3(half, half, half));
const handles = [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => [-1, 0, 1].flatMap(z => {
  const direction = new Vector3(x, y, z);
  const adjacent = axes.filter(axis => axis.normal.dot(direction) > 0);
  if (adjacent.length < 2) return [];
  const thickness = adjacent.length === 3 ? 4.6 : 3.7;
  const span = half - 6;
  const extent = new Vector3(x ? thickness : span, y ? thickness : span, z ? thickness : span);
  return [{
    name: adjacent.map(axis => axis.name).join('-'),
    label: adjacent.map(axis => axis.label).join('') + (adjacent.length === 2 ? uiText("边") : uiText("顶点")),
    adjacent, direction: direction.clone().normalize(), faces: box(direction.multiplyScalar(half), extent),
  }];
}))).sort((left, right) => left.adjacent.length - right.adjacent.length);

const bearings = ['N', 'E', 'S', 'W'].map((label, index) => ({
  label, point: new Vector3(Math.sin(index * Math.PI / 2) * 42, -ringHeight, -Math.cos(index * Math.PI / 2) * 42),
}));

function CompassArt() {
  return <g>
    <ellipse rx={ringRadius} className="model-ring-rim" />
    {bearings.map(({ label }) => <text className="model-ring-label" key={label} textAnchor="middle" dy=".32em">{label}</text>)}
  </g>;
}

export function ModelOrientation({ scene, stopRotation, resetCamera }: {
  scene: ModelScene; stopRotation(): void; resetCamera(): void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number; orbit: Spherical; ring: boolean; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const { controls } = scene;
  useLayoutEffect(() => {
    const drawing = svg.current!;
    const [rearRing, faceLayer, handleLayer, frontRing] = drawing.children;
    const ellipses = drawing.querySelectorAll('.model-ring ellipse');
    const labels = [rearRing.querySelectorAll('text'), frontRing.querySelectorAll('text')];
    let previousPolar: number, previousYaw: number;
    function project() {
      const phi = controls.getPolarAngle();
      const yaw = controls.getAzimuthalAngle();
      if (phi === previousPolar && yaw === previousYaw) return;
      previousPolar = phi;
      previousYaw = yaw;
      const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      const toward = new Vector3(Math.sin(yaw) * Math.sin(phi), Math.cos(phi), Math.cos(yaw) * Math.sin(phi));
      const down = right.clone().cross(toward);
      const visible = (normal: Vector3) => normal.dot(toward) > .005;
      const points = (vertices: Vector3[]) => vertices.map(point => point.dot(right) + ',' + point.dot(down)).join(' ');

      // The ring lies below the entire cube, so its projection occludes the cube when viewed from below.
      const ringInFront = toward.y < 0;
      rearRing.firstElementChild!.setAttribute('display', ringInFront ? 'none' : 'inline');
      frontRing.setAttribute('display', ringInFront ? 'inline' : 'none');
      const centerY = String(-ringHeight * down.y);
      const radiusY = String(Math.max(1, ringRadius * Math.abs(toward.y)));
      for (const ellipse of ellipses) {
        ellipse.setAttribute('cy', centerY);
        ellipse.setAttribute('ry', radiusY);
      }
      bearings.forEach(({ point }, index) => {
        const x = String(point.dot(right));
        const y = String(point.dot(down));
        const display = Math.abs(toward.y) < .15 && point.dot(toward) < 0 ? 'none' : 'inline';
        for (const ringLabels of labels) {
          ringLabels[index].setAttribute('x', x);
          ringLabels[index].setAttribute('y', y);
          ringLabels[index].setAttribute('display', display);
        }
      });
      faces.forEach((face, index) => {
        const group = faceLayer.children[index];
        const showing = visible(face.normal);
        group.setAttribute('display', showing ? 'inline' : 'none');
        if (!showing) return;
        const [shape, tint, title] = group.children;
        const center = face.normal.clone().multiplyScalar(half);
        shape.setAttribute('points', points(face.vertices));
        tint.setAttribute('points', points(rectangle(center, face.right.clone().multiplyScalar(half - 5), face.down.clone().multiplyScalar(half - 5))));
        title.setAttribute('transform', 'matrix(' + [
          face.right.dot(right), face.right.dot(down), face.down.dot(right), face.down.dot(down), center.dot(right), center.dot(down),
        ].join(' ') + ')');
      });
      handles.forEach((handle, index) => {
        const group = handleLayer.children[index];
        const showing = handle.adjacent.some(axis => visible(axis.normal));
        group.setAttribute('display', showing ? 'inline' : 'none');
        if (!showing) return;
        handle.faces.forEach((side, faceIndex) => {
          const facet = group.children[faceIndex];
          const showing = visible(side.normal);
          facet.setAttribute('display', showing ? 'inline' : 'none');
          if (showing) for (const polygon of facet.children) polygon.setAttribute('points', points(side.vertices));
        });
      });
    }
    project();
    controls.addEventListener('change', project);
    return () => controls.removeEventListener('change', project);
  }, [controls]);

  function aim(offset: Vector3) {
    scene.camera.position.copy(controls.target).add(offset);
    controls.update();
  }

  function align(direction: Vector3) {
    stopRotation();
    scene.orientCamera(direction);
  }

  function targetEvents(direction: Vector3) {
    return {
      onClick: (event: React.MouseEvent<SVGGElement>) => { if (!event.detail || !suppressClick.current) align(direction); },
      onKeyDown: (event: React.KeyboardEvent<SVGGElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        align(direction);
      },
    };
  }

  return <div className="model-orientation" role="group" aria-label={uiText("视角方块")}
    aria-description={uiText("拖动方块旋转，点选面、边或顶点对齐。拖动圆盘水平旋转。")}>
    <button type="button" className="model-orientation-home" aria-label={uiText("重置相机")} title={uiText("重置相机")}
      onClick={resetCamera}><Icon name="home" /></button>
    <svg className="model-orientation-cube" ref={svg} viewBox="-48 -48 96 96" onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      const target = event.target as SVGElement;
      const owner = target.closest('.model-cube-target, .model-ring');
      if (!owner) return;
      stopRotation();
      scene.pauseOrbit();
      suppressClick.current = false;
      const orbit = new Spherical().setFromVector3(scene.camera.position.clone().sub(controls.target));
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, orbit, ring: owner.classList.contains('model-ring'), moved: false };
      owner.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      const start = gesture.current;
      if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x;
      const dy = start.ring ? 0 : event.clientY - start.y;
      if (!start.moved && Math.hypot(dx, dy) < 3) return;
      start.moved = true;
      const orbit = start.orbit.clone();
      orbit.theta -= dx * (start.ring ? ringSpeed : dragSpeed);
      orbit.phi = Math.max(0, Math.min(Math.PI, orbit.phi - dy * dragSpeed));
      aim(new Vector3().setFromSpherical(orbit.makeSafe()));
    }} onPointerUp={event => {
      if (gesture.current?.id !== event.pointerId) return;
      suppressClick.current = gesture.current.moved;
      gesture.current = null;
    }} onPointerCancel={() => { gesture.current = null; }} onLostPointerCapture={() => { gesture.current = null; }}>
      <g className="model-ring" aria-hidden="true">
        <CompassArt />
        {/* Keep the wider hit area behind the cube so visible cube targets still receive clicks. */}
        <ellipse rx={ringRadius} className="model-ring-hit" />
      </g>
      <g>{faces.map(face => <g className="model-cube-target" key={face.name} role="button" tabIndex={0}
        data-face={face.name} aria-label={face.label + uiText("视图")} {...targetEvents(face.normal)}>
        <polygon className="model-cube-face model-cube-hit" style={{ '--facet-light': face.light } as CSSProperties} />
        <polygon className="model-cube-tint" />
        <text className="model-cube-label" textAnchor="middle" dy=".32em">{face.name}</text>
      </g>)}</g>
      <g>{handles.map(handle => <g className="model-cube-target" key={handle.name} role="button" tabIndex={0} data-face={handle.name}
        data-handle={handle.adjacent.length === 3 ? 'corner' : 'edge'} aria-label={handle.label + uiText("视图")} {...targetEvents(handle.direction)}>
        {handle.faces.map(face => <g key={face.name}>
          <polygon className="model-cube-marker" style={{ '--facet-light': face.light } as CSSProperties} />
          <polygon className="model-cube-hit" />
        </g>)}
        <text className="model-cube-hint" aria-hidden="true" textAnchor="middle" y="62">{handle.label}</text>
      </g>)}</g>
      <g className="model-ring model-ring-front" display="none" aria-hidden="true"><CompassArt /></g>
    </svg>
  </div>;
}
