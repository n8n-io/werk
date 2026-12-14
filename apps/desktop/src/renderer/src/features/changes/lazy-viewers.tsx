import {deferred} from '@/lib/deferred';

const loading = () => <div className="w-full" style={{height: 40}} />;

export const DiffViewer = deferred(
  () => import('./diff-viewer').then(m => m.DiffViewer),
  props => (
    <div className="w-full" style={{height: props.initialHeight ?? 40}} />
  ),
);

export const CodeViewer = deferred(
  () => import('./code-viewer').then(m => m.CodeViewer),
  loading,
);

export const FileEditor = deferred(
  () => import('./file-editor').then(m => m.FileEditor),
  loading,
);

export const CompareEditor = deferred(
  () => import('./file-editor').then(m => m.CompareEditor),
  loading,
);
