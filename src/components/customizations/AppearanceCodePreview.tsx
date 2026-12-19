export function AppearanceCodePreview() {
  return (
    <div class="osp-code-preview" aria-label="Editor and palette code preview">
      <div class="osp-code-preview-caption">
        Live preview for CodeMirror syntax tokens, accent color, code font, and font size.
      </div>
      <pre class="osp-code-preview-pre">
        <code>
          <span class="osp-tok-kw">export async function</span>{' '}
          <span class="osp-tok-fn">connectWorkspace</span>
          <span class="osp-tok-punc">(</span>
          <span class="osp-tok-param">root</span>
          <span class="osp-tok-punc">:</span> <span class="osp-tok-kw">string</span>
          <span class="osp-tok-punc">)</span> <span class="osp-tok-punc">{'{'}</span>
          {'\n'}
          {'  '}
          <span class="osp-tok-cmt">{'// Theme accent & palette preview'}</span>
          {'\n'}
          {'  '}
          <span class="osp-tok-kw">const</span> <span class="osp-tok-param">label</span>{' '}
          <span class="osp-tok-punc">=</span> <span class="osp-tok-str">'OpenPi Ready'</span>
          {'\n'}
          {'  '}
          <span class="osp-tok-kw">const</span> <span class="osp-tok-param">retries</span>{' '}
          <span class="osp-tok-punc">=</span> <span class="osp-tok-const">3</span>
          {'\n'}
          {'  '}
          <span class="osp-tok-kw">return</span> <span class="osp-tok-punc">{'{'}</span> root,
          label, retries <span class="osp-tok-punc">{'}'}</span>
          {'\n'}
          <span class="osp-tok-punc">{'}'}</span>
        </code>
      </pre>
    </div>
  )
}
