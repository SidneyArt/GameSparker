import { uiText } from './language.ts';
import { useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import type { VisualNote, VisualNoteInput } from '../shared/visual-annotations.ts';
import { outputQuery } from '../shared/contracts.ts';
export { annotationPrompt } from '../shared/visual-annotations.ts';
import { api, describeError, json } from './api.ts';
import { annotationAttachment, type AnnotationActions } from './visual-annotation.tsx';
import { HtmlBrowser } from './html-browser.tsx';

export async function annotationFile(note: VisualNote) {
  const result = await fetch(note.imageUrl + '?marked=1');
  if (!result.ok) throw new Error('无法读取批注截图。');
  return annotationAttachment(await result.blob(), uiText('画面批注') + '-' + note.id.slice(0,8));
}

export function useCandidateAnnotations(path: string | undefined, attach: (note: VisualNote) => void | Promise<void>,
  report: (message: string) => void): AnnotationActions | undefined {
  const [loaded, setLoaded] = useState<{ path: string; notes: VisualNote[] }>();
  const activePath = useRef(path);
  activePath.current = path;
  useEffect(() => {
    if (!path) return;
    const request = new AbortController();
    void api<VisualNote[]>(path,{ signal: request.signal }).then(notes => {
      if (!request.signal.aborted) setLoaded(current => ({ path, notes: [...notes,...(current?.path === path ?
        current.notes.filter(item => !notes.some(note => item.id === note.id)) : [])] }));
    }).catch(cause => { if (!request.signal.aborted) report(describeError(cause)); });
    return () => request.abort();
  },[path,report]);
  if (!path) return;
  return { notes: loaded?.path === path ? loaded.notes : [], attach, async save(input: VisualNoteInput) {
    const note = await api<VisualNote>(path,json('POST',input));
    if (activePath.current === path) setLoaded(current => ({ path, notes: [...(current?.path === path ? current.notes : []),note] }));
    return note;
  } };
}

export function AnnotatedHtmlBrowser({ projectId, attachNote, loadAnnotations = true, ...props }: ComponentProps<typeof HtmlBrowser> & {
  projectId: string; attachNote(note: VisualNote): Promise<void>; loadAnnotations?: boolean;
}) {
  const [error,setError] = useState('');
  const target = props.tab.target ?? props.tab.initial;
  const [url, query] = (target?.kind === 'document' ? target.document.previewUrl : '').split('?');
  const prefix = '/api/projects/' + projectId + '/';
  const path = url.startsWith(prefix) ? url.slice(4) : '';
  const params = new URLSearchParams(query);
  const revision = params.get('revision');
  const notes = path.endsWith('/html-preview') ? path.replace(/\/html-preview$/, '/visual-notes')
    : path.endsWith('/html-game') ? path.replace(/\/html-game$/, '/game/visual-notes')
      + outputQuery(params.get('output') ?? undefined, revision ? { revision } : undefined) : undefined;
  const actions = useCandidateAnnotations(loadAnnotations ? notes : undefined,attachNote,setError);
  return <>{props.visible && error && <small role="alert" className="error">{uiText(error)}</small>}
    <HtmlBrowser {...props} notes={actions?.notes} annotationActions={props.onAttach ? actions : undefined} /></>;
}
