import { uiText, useLanguage } from './language.ts';
import { isValidElement, memo, useDeferredValue, useMemo } from 'react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AgentCopy } from './agent-copy.tsx';

const components: Components = {
  pre: ({ children, node: _node }) => {
    const code = isValidElement<{ children?: ReactNode; className?: string }>(children) ? children.props : undefined;
    const raw = typeof code?.children === 'string' ? code.children : undefined;
    const language = code?.className?.replace(/^language-/, '');
    return <div className="agent-code-block">
      <div className="agent-code-toolbar"><span>{language || uiText("代码")}</span>{raw && <AgentCopy text={raw} label={uiText("复制代码")} />}</div>
      <pre>{children}</pre>
    </div>;
  },
  // Artifacts are rendered from the run's verified candidate URL.
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
};

export default memo(function AgentMarkdown({ answer }: { answer: string }) {
  const language = useLanguage();
  const content = useDeferredValue(answer);
  return useMemo(() => <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{content}</Markdown>, [content, language]);
});
