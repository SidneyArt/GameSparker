export const whiteboardMime = 'application/vnd.gamesparker.canvas+json';
export const maxWhiteboardBytes = 24 * 1024 ** 2;

export type WhiteboardSide = 'top' | 'right' | 'bottom' | 'left';
interface NodeBounds {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface WhiteboardTextNode extends NodeBounds {
  type: 'text';
  text: string;
}

export interface WhiteboardFileNode extends NodeBounds {
  type: 'file';
  file: string;
  assetId?: string;
  versionId?: string;
  mime?: string;
  data?: string;
  pixel?: boolean;
}

export const whiteboardGenerators = ['text', 'image', 'video', 'model3d', 'animate3d', 'speech', 'sound', 'music', 'transcribe'] as const;
export type WhiteboardGenerator = typeof whiteboardGenerators[number];
export const whiteboardPixelLevels = ['coarse', 'classic', 'detailed'] as const;
export type WhiteboardPixelLevel = typeof whiteboardPixelLevels[number];
export const whiteboardImageRatios = ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '21:9'] as const;
export type WhiteboardImageRatio = typeof whiteboardImageRatios[number];
export const whiteboardImageStyles = ['image', 'transparent', 'sprite-sheet'] as const;
export type WhiteboardImageStyle = typeof whiteboardImageStyles[number];

export interface WhiteboardGenerationNode extends NodeBounds {
  type: 'generation';
  tool: WhiteboardGenerator;
  title?: string;
  prompt: string;
  instructions?: string;
  pixelLevel?: WhiteboardPixelLevel;
  ratio?: WhiteboardImageRatio;
  style?: WhiteboardImageStyle;
  provider?: string;
  seconds?: number;
  videoMode?: 'frames' | 'references';
  actions?: number[];
  rig?: 'biped' | 'quadruped';
  language?: string;
  jobId?: string;
}

export interface WhiteboardGroupNode extends NodeBounds {
  type: 'group';
  label?: string;
  collapsed?: boolean;
  collapsedNodes?: string[];
}

export const whiteboardShapes = ['freehand', 'rectangle', 'ellipse', 'diamond', 'line', 'arrow'] as const;
export type WhiteboardShape = typeof whiteboardShapes[number];
export const maxDrawingPoints = 4096;
export const defaultWhiteboardStrokeWidth = 2.5;
const maxWhiteboardStrokeWidth = 12;
export const whiteboardStrokeWidths = [1, defaultWhiteboardStrokeWidth, 4, 7, maxWhiteboardStrokeWidth] as const;
export interface WhiteboardDrawingNode extends NodeBounds {
  type: 'drawing';
  shape: WhiteboardShape;
  points?: [number, number][];
  strokeWidth?: number;
}

export type WhiteboardNode = WhiteboardTextNode | WhiteboardFileNode
  | WhiteboardGroupNode | WhiteboardDrawingNode | WhiteboardGenerationNode
  | (NodeBounds & { type: 'link'; url: string });
export interface WhiteboardEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: WhiteboardSide;
  toSide?: WhiteboardSide;
  fromEnd?: 'none' | 'arrow';
  toEnd?: 'none' | 'arrow';
  label?: string;
  color?: string;
}

export interface WhiteboardDocument {
  nodes: WhiteboardNode[];
  edges: WhiteboardEdge[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function optionalText(value: unknown) {
  return value === undefined || typeof value === 'string';
}

function validNode(node: unknown): node is WhiteboardNode {
  if (!record(node) || !identifier(node.id) || !optionalText(node.color)) return false;
  if (![node.x, node.y, node.width, node.height].every(Number.isFinite)
    || Number(node.width) <= 0 || Number(node.height) <= 0) return false;
  if (node.type === 'text') return typeof node.text === 'string';
  if (node.type === 'generation') {
    return (whiteboardGenerators as readonly unknown[]).includes(node.tool)
      && typeof node.prompt === 'string' && node.prompt.length <= 6000
      && [node.title, node.instructions, node.provider].every(optionalText)
      && (node.jobId === undefined || (typeof node.jobId === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(node.jobId)))
      && (node.pixelLevel === undefined || (whiteboardPixelLevels as readonly unknown[]).includes(node.pixelLevel))
      && (node.ratio === undefined || (whiteboardImageRatios as readonly unknown[]).includes(node.ratio))
      && (node.style === undefined || (whiteboardImageStyles as readonly unknown[]).includes(node.style))
      && (node.seconds === undefined || (typeof node.seconds === 'number' && Number.isInteger(node.seconds) && node.seconds >= 3 && node.seconds <= 15))
      && (node.videoMode === undefined || node.videoMode === 'frames' || node.videoMode === 'references')
      && (node.rig === undefined || node.rig === 'biped' || node.rig === 'quadruped')
      && (node.language === undefined || (typeof node.language === 'string' && /^[a-z]{2,3}$/.test(node.language)))
      && (node.actions === undefined || (Array.isArray(node.actions) && node.actions.length <= 10
        && node.actions.every(id => typeof id === 'number' && Number.isInteger(id) && id >= 0)));
  }
  if (node.type === 'group') {
    return optionalText(node.label) && (node.collapsed === undefined || typeof node.collapsed === 'boolean')
      && (node.collapsedNodes === undefined || (Array.isArray(node.collapsedNodes) && node.collapsedNodes.every(identifier)));
  }
  if (node.type === 'drawing') {
    if (!(whiteboardShapes as readonly unknown[]).includes(node.shape)) return false;
    if (node.strokeWidth !== undefined && (typeof node.strokeWidth !== 'number' || !Number.isFinite(node.strokeWidth)
      || node.strokeWidth <= 0 || node.strokeWidth > maxWhiteboardStrokeWidth)) return false;
    if (node.shape === 'freehand' || node.shape === 'line' || node.shape === 'arrow') {
      return Array.isArray(node.points) && node.points.length >= 2 && node.points.length <= maxDrawingPoints
        && (node.shape === 'freehand' || node.points.length === 2)
        && node.points.every(point => Array.isArray(point) && point.length === 2
          && point.every(coordinate => typeof coordinate === 'number' && Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1));
    }
    return node.points === undefined;
  }
  if (node.type === 'link') return typeof node.url === 'string' && /^https?:\/\//i.test(node.url);
  if (node.type !== 'file' || !identifier(node.file)
    || ![node.assetId, node.versionId].every(id => id === undefined || identifier(id))
    || (node.pixel !== undefined && typeof node.pixel !== 'boolean')
    || !optionalText(node.mime)) return false;
  if (node.data === undefined) return true;
  return typeof node.data === 'string' && node.data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(node.data);
}

const sides = new Set<unknown>([undefined, 'top', 'right', 'bottom', 'left']);
const ends = new Set<unknown>([undefined, 'arrow', 'none']);
function validEdge(edge: unknown): edge is WhiteboardEdge {
  return record(edge) && identifier(edge.id) && identifier(edge.fromNode) && identifier(edge.toNode)
    && sides.has(edge.fromSide) && sides.has(edge.toSide) && ends.has(edge.fromEnd) && ends.has(edge.toEnd)
    && optionalText(edge.label) && optionalText(edge.color);
}

export function parseWhiteboard(source: string, unlimitedAssets = false): WhiteboardDocument {
  if (!unlimitedAssets && (source.length > maxWhiteboardBytes || new TextEncoder().encode(source).length > maxWhiteboardBytes)) {
    throw new Error('白板文件超过 24 MiB 上限。');
  }
  const document: unknown = JSON.parse(source.replace(/^\uFEFF/, ''));
  if (!record(document)) throw new Error('白板文件应为 JSON 对象。');
  const { nodes = [], edges = [] } = document;
  if (!Array.isArray(nodes) || !nodes.every(validNode)) throw new Error('白板包含无效或尚不支持的节点。');
  if (!Array.isArray(edges) || !edges.every(validEdge)) throw new Error('白板包含无效的连线。');
  const nodeIds = new Set(nodes.map(node => node.id));
  const edgeIds = new Set(edges.map(edge => edge.id));
  if (nodeIds.size !== nodes.length || edgeIds.size !== edges.length) throw new Error('白板包含重复的节点或连线编号。');
  if (edges.some(edge => !nodeIds.has(edge.fromNode) || !nodeIds.has(edge.toNode))) throw new Error('白板连线引用了不存在的节点。');
  return { ...document, nodes, edges };
}
