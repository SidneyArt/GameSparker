import type { Runner } from '../shared/contracts.ts';
import { Brand } from './brand.tsx';
import codexOnDark from './codex-on-dark.png';
import codexOnLight from './codex-on-light.png';

export function AgentProviderLogo({ runner }: { runner: Runner }) {
  return <span className="agent-provider-logo" aria-hidden="true">{runner === 'codex' ?
    <><img className="codex-on-dark" src={codexOnDark} alt="" /><img className="codex-on-light" src={codexOnLight} alt="" /></>
    : <Brand />}</span>;
}
