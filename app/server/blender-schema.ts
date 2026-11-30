import { Type, type Static } from 'typebox';

const name = Type.String({ minLength: 1, maxLength: 96 });
const identifier = Type.String({ pattern: '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' });
const coordinate = Type.Number({ minimum: -100000, maximum: 100000 });
const vector = Type.Array(coordinate, { minItems: 3, maxItems: 3 });
const color = Type.Number({ minimum: 0, maximum: 1 });
const index = Type.Integer({ minimum: 0, maximum: 8191 });
const op = Type.Object({
  action: Type.Union(['cube','sphere','cylinder','cone','torus','plane','mesh','modify','delete','duplicate'].map(value => Type.Literal(value))),
  name, target: Type.Optional(name),
  location: Type.Optional(vector), rotation: Type.Optional(vector), scale: Type.Optional(vector),
  color: Type.Optional(Type.Array(color, { minItems: 3, maxItems: 3 })), smooth: Type.Optional(Type.Boolean()),
  bevel: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
  vertices: Type.Optional(Type.Array(vector, { maxItems: 8192 })),
  faces: Type.Optional(Type.Array(Type.Array(index, { minItems: 3, maxItems: 32 }), { maxItems: 8192 })),
}, { additionalProperties: false });
export const blenderToolSchema = Type.Object({
  temporary: Type.Optional(Type.Boolean()),
  filename: name,
  versionId: Type.Optional(identifier),
  projectPath: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  previous: Type.Optional(Type.Boolean()),
  previousRunId: Type.Optional(identifier),
  previousOutputId: Type.Optional(identifier),
  operations: Type.Array(op, { maxItems: 300 }),
}, { additionalProperties: false });
export type BlenderToolInput = Static<typeof blenderToolSchema>;
export const blenderListSchema = Type.Object({ path: Type.Optional(Type.String({ maxLength: 1024 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000_000 })) }, { additionalProperties: false });
