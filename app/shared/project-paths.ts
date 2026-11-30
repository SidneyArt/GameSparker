export const maxProjectPath = 420;

export function validProjectNamePart(part: string) {
  return Boolean(part) && !part.startsWith('.') && !/[ .]$/.test(part) && !/[<>:"/\\|?*\p{Cc}]/u.test(part)
    && !/^(?:con|nul|prn|aux|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part);
}
