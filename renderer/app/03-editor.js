// ---------- редактор ----------

// Вставка из Word и других офисных программ: абзац на строку, тире сохраняются (см. src/paste.js).
function handleOfficePaste(view, event) {
  const cd = event.clipboardData;
  if (!cd || !view.editable || !pasteAsParagraphs(cd.getData('text/html'), cd.getData('text/plain'))) return false;
  const paragraphs = officeTextToParagraphs(cd.getData('text/plain'));
  if (!paragraphs.length) return false;
  const { schema } = view.state;
  const nodes = paragraphs.map((p) => {
    if (schema.nodes.horizontalRule && /^(?:\*\*\*|\*\s+\*\s+\*|---)$/.test(p.trim())) {
      return schema.nodes.horizontalRule.create();
    }
    return schema.nodes.paragraph.create(null, schema.text(p));
  });
  event.preventDefault();
  const openStart = nodes[0].isTextblock ? 1 : 0;
  const openEnd = nodes[nodes.length - 1].isTextblock ? 1 : 0;
  view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.from(nodes), openStart, openEnd)).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
  return true;
}

// Копирование как обычный текст (см. src/clip.js): разделитель уходит строкой «***» (в окне он нарисован так же), а в режиме
// «Красная строка» перед абзацами ставится длинный пробел, чтобы отступ дошёл до сайта. Сам текст главы при этом не меняется.
function clipboardText(slice, view) {
  const leaf = (node) => {
    if (node.type.name === 'hardBreak') return '\n';
    const f = node.type.spec.leafText;
    return f ? f(node) : '';
  };
  const blocks = [];
  slice.content.forEach((child, _offset, i) => {
    const name = child.type.name;
    const text = child.textBetween(0, child.content.size, '\n\n', leaf);
    const kind = name === 'paragraph' ? 'paragraph' : name === 'heading' ? 'heading' : name === 'blockquote' ? 'quote' : name === 'horizontalRule' ? 'rule' : 'other';
    // первый абзац взят не с начала, если выделение началось посреди него (слайс при этом «открыт» с начала)
    const partial = i === 0 && slice.openStart > 0 && !(view && view.state && view.state.selection.$from.parentOffset === 0);
    blocks.push({ kind, text, partial });
  });
  return clipboardPlain(blocks, { indent: settings.para === 'indent' });
}

const handleEditorDoubleClick = (view, pos, event) => handleWordDoubleClick(view, pos, event, LANG);

function initEditor() {
  editor = new Editor({
    element: $('#editor'),
    extensions: [
      StarterKit.configure({ paragraph: false, horizontalRule: false }),
      AlignParagraph,
      KabinetRule,
      SearchHighlight.configure({ onChange: () => { if (typeof syncChapterSearchUi === 'function') syncChapterSearchUi(); } }),
      ParaFocus.configure({ getEnabled: () => settings.paraFocus }),
      NameLinks,
      SpellSkip,
      Comments,
      TypeAnim.configure({ isEnabled: () => settings.typeAnim }),
      HiddenMarks.configure({ getOptions: () => ({ on: settings.marks, spaces: settings.marksSpaces }) }),
      Typography.configure({ getOptions: () => ({ enabled: settings.typo, quotes: true, dashes: true, nbsp: settings.typoNbsp, autoCap: settings.autoCap, lang: LANG }) }),
      LangIssues.configure({ onChange: () => { if (checker) checker.scheduleRender(); } }),
      TextAnalysis.configure({ getConfig: () => ({ cats: settings.an, longMin: settings.anLongMin, fillers: settings.fillers, fillerSkipSpeech: settings.fillerSkipSpeech, repeatWin: settings.anRepeatWin, tenseMode: settings.tenseMode, skip: project ? project.analysisSkip : null }), onStats: showAnalysisStats }),
      Markdown.configure({ html: false, tightLists: true, breaks: false, transformPastedText: true }),
    ],
    content: '',
    editable: false,
    editorProps: { handlePaste: handleOfficePaste, clipboardTextSerializer: clipboardText, handleDoubleClick: handleEditorDoubleClick },
    onUpdate: () => {
      scheduleTense();
      scheduleRhythm();
      scheduleCommentRefresh();
      scheduleStyleShadow();
      if (typeof syncChapterSearchUi === 'function') syncChapterSearchUi();
      if (loading || !currentId || !isTextKind(currentKind)) return;
      markDirty();
      scheduleCenter();
      scheduleCount();
    },
    onSelectionUpdate: () => { scheduleCenter(); updateSelectionInfo(); updateCommentButton(); },
    onTransaction: ({ transaction: tr }) => {
      if (!tr || tr.docChanged || tr.selectionSet || tr.storedMarksSet) updateToolbar();
      if (!tr || !tr.docChanged || loading || !currentId || !isTextKind(currentKind)) return;
      const forcedNonTyped = typeof window !== 'undefined' && (window.__kabinetNonTypedUntil || 0) > Date.now();
      const isHistory = !!tr.getMeta('history$');
      const isNonTyped = !!(forcedNonTyped || tr.getMeta('paste') || tr.getMeta('uiEvent') === 'paste' || tr.getMeta('uiEvent') === 'drop' || tr.getMeta('kabinetNonTyped'));
      const before = countDocWords(tr.before);
      const after = countDocWords(tr.doc);
      const delta = after - before;
      let inserted = false;
      for (const step of tr.steps || []) {
        if (step.slice && step.slice.content && step.slice.content.size > 0) {
          inserted = true;
          break;
        }
      }
      const docKey = `${project ? project.name : ''}:${currentId}`;
      if (typeof onManualEditorInput === 'function') {
        onManualEditorInput({ docKey, before, after, delta, inserted, isNonTyped, isHistory });
      }
    },
  });

  // Строка держится по центру только пока пользователь печатает или двигает курсор клавишами.
  // Клик мышью в любое место текста лист не двигает.
  editor.view.dom.addEventListener('keydown', (e) => {
    followCaret = true;
    playKeySound(e);
  });
  editor.view.dom.addEventListener('mousedown', () => { followCaret = false; });
  wireLinkHover({
    dom: editor.view.dom,
    pop: $('#linkPop'),
    scroller: $('#paper-area'),
    getCard: (kind, id) => cardIdx.find((c) => c.kind === kind && c.id === id),
    getImageUrl,
    isEnabled: () => settings.links && !document.body.classList.contains('card-open'),
    onOpen: (kind, id) => openCardById(kind, id),
  });
}

