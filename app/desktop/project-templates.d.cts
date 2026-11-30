export const templateIds: readonly string[];
type TemplateFile = { relative: string; sha256: string; bytes: string };
export function readTemplateFiles(templateId: string): Promise<{ relative: string; bytes: Buffer }[]>;
export function templateSeed(templateId: string): Promise<TemplateFile & { assets: TemplateFile[] }>;
