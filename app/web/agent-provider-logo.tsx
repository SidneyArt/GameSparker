import type { Runner } from '../shared/contracts.ts';
import { Brand } from './brand.tsx';
import codexOnDark from './codex-on-dark.png';
import codexOnLight from './codex-on-light.png';
import opencodeOnDark from './opencode-on-dark.png';
import opencodeOnLight from './opencode-on-light.png';
import deepseekMark from './deepseek-harness-mark.svg';
import antigravityMark from './media-provider-logos/antigravity.svg';
import codebuddyMark from './media-provider-logos/codebuddy.svg';

export function AgentProviderLogo({ runner }: { runner: Runner }) {
  let mark;
  switch (runner) {
    case 'codex':
      mark = <><img className="logo-on-dark" src={codexOnDark} alt="" /><img className="logo-on-light" src={codexOnLight} alt="" /></>;
      break;
    case 'opencode':
      mark = <><img className="logo-on-dark" src={opencodeOnDark} alt="" /><img className="logo-on-light" src={opencodeOnLight} alt="" /></>;
      break;
    case 'claude':
      mark = <svg viewBox="0 0 24 24" fill="none"><path fill="#d78367" fillRule="evenodd"
        d="M5 6h14v3h3v4h-3v4h-2v3h-2v-3H9v3H7v-3H5v-4H2V9h3V6Zm3 4v2h2v-2H8Zm6 0v2h2v-2h-2Z" /></svg>;
      break;
    case 'deepseek-harness':
      mark = <img src={deepseekMark} alt="" />;
      break;
    case 'antigravity':
      mark = <img src={antigravityMark} alt="" />;
      break;
    case 'codebuddy':
      mark = <img src={codebuddyMark} alt="" />;
      break;
    default: mark = <Brand tight />;
  }
  return <span className="agent-provider-logo" aria-hidden="true">{mark}</span>;
}
