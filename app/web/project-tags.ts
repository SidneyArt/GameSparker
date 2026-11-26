import { ungroupedTagGroup, type Tag } from '../shared/contracts.ts';
import { getLanguage, uiText } from './language.ts';

export const tagGroupTitle = (name: string) => name === ungroupedTagGroup ? uiText(name) : name;

export function groupProjectTags(tags: Tag[], groupNames: readonly string[] = []) {
  const byName = Map.groupBy(tags, tag => tag.group || ungroupedTagGroup);
  const groups = new Set([...groupNames.filter(Boolean), ...byName.keys()]);
  return [...groups].sort((a, b) => a === ungroupedTagGroup ? 1 : b === ungroupedTagGroup ? -1 : a.localeCompare(b, getLanguage()))
    .map(name => ({ name, tags: byName.get(name) ?? [] }));
}
