export const templateIds: readonly string[];
export function readTemplate(templateId: string): Promise<Buffer>;
export function templateSeed(templateId: string): Promise<{ relative: string; sha256: string; bytes: string }>;
