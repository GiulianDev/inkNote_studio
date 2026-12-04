/**
 * @module shared/ui-components/enter-submit
 *
 * Helper per la conferma tramite tasto Invio sui campi titolo a riga singola.
 * Supporta tastiere fisiche e virtuali (iPadOS/Android/Windows), composizione
 * predittiva / Scribble (`isComposing: true`), eventi IME con `key: 'Unidentified'`
 * e `keyCode: 13`, `keypress`, `beforeinput` (`insertLineBreak` / `insertParagraph`)
 * e `submit` nativo del `<form>`, evitando doppi invii nello stesso turno.
 */

export function isEnterConfirmKeyEvent(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  // Durante la selezione candidati CJK/IME il browser usa Process / 229: non confermare prematuramente
  if (e.key === 'Process' || e.keyCode === 229 || e.which === 229) return false;

  if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.key === '\r' || e.key === '\n') {
    return true;
  }
  if (e.keyCode === 13 || e.which === 13) {
    return true;
  }
  return false;
}

export function isEnterConfirmBeforeInputEvent(e) {
  if (!e || typeof e !== 'object') return false;
  return e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph';
}

export function bindSingleLineEnterSubmit({
  input,
  form = null,
  onSubmit
} = {}) {
  if (typeof onSubmit !== 'function') {
    return () => {};
  }

  let _handledInCurrentTurn = false;
  let _turnResetTimer = null;

  const markTurnHandled = () => {
    _handledInCurrentTurn = true;
    if (_turnResetTimer !== null) return;
    _turnResetTimer = setTimeout(() => {
      _turnResetTimer = null;
      _handledInCurrentTurn = false;
    }, 0);
  };

  const triggerFromInput = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (_handledInCurrentTurn) return false;
    markTurnHandled();
    onSubmit(e);
    return true;
  };

  const handleKeyDown = (e) => {
    if (!isEnterConfirmKeyEvent(e)) return;
    triggerFromInput(e);
  };

  const handleKeyPress = (e) => {
    if (!isEnterConfirmKeyEvent(e)) return;
    triggerFromInput(e);
  };

  const handleBeforeInput = (e) => {
    if (!isEnterConfirmBeforeInputEvent(e)) return;
    triggerFromInput(e);
  };

  const handleFormSubmit = (e) => {
    e?.preventDefault?.();
    if (_handledInCurrentTurn) return false;
    onSubmit(e);
    return true;
  };

  if (input && input.dataset?.enterSubmitBound !== '1') {
    if (input.dataset) input.dataset.enterSubmitBound = '1';
    input.addEventListener('keydown', handleKeyDown);
    input.addEventListener('keypress', handleKeyPress);
    input.addEventListener('beforeinput', handleBeforeInput);
  }

  if (form && form.dataset?.enterSubmitFormBound !== '1') {
    if (form.dataset) form.dataset.enterSubmitFormBound = '1';
    form.addEventListener('submit', handleFormSubmit);
  }

  return () => {
    if (_turnResetTimer !== null) {
      clearTimeout(_turnResetTimer);
      _turnResetTimer = null;
    }
    _handledInCurrentTurn = false;
    if (input) {
      input.removeEventListener('keydown', handleKeyDown);
      input.removeEventListener('keypress', handleKeyPress);
      input.removeEventListener('beforeinput', handleBeforeInput);
      if (input.dataset) delete input.dataset.enterSubmitBound;
    }
    if (form) {
      form.removeEventListener('submit', handleFormSubmit);
      if (form.dataset) delete form.dataset.enterSubmitFormBound;
    }
  };
}
