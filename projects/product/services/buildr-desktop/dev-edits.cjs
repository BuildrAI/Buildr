// Dev preload only. Compare live fields to their pre-edit state, never their React-controlled defaultValue.
{
  const edits = new WeakMap();
  const fields = 'input,textarea,[contenteditable=true]';
  const value = field => field.isContentEditable ? field.textContent : field.value;
  document.addEventListener('beforeinput', event => {
    const field = event.target.closest?.(fields);
    if (!event.isTrusted || !field || edits.has(field) ||
        field.matches('input[type=search],input[type=hidden],[role=searchbox],[role=combobox],.bot-search-field') ||
        field.closest('[role=search]')) return;
    edits.set(field, value(field));
  }, true);
  window.addEventListener('buildr:check-edits', event => {
    for (const field of document.querySelectorAll(fields)) {
      if (!edits.has(field) || field.disabled || field.readOnly) continue;
      if (value(field) !== edits.get(field)) {
        event.preventDefault();
        return;
      }
      edits.delete(field);
    }
  });
}
