import test from 'node:test';
import assert from 'node:assert/strict';
import { designKey, draftReducer, emptyDraft, languageChange, savedDesign, viewDraft } from '../web/maintenance/draft.js';
import { maintenanceDefaultText } from '../shared/maintenance-design.js';

const saved = { title: 'Back soon', message: 'Soon.' };
const edit = (state, changes, key = 'shared') => draftReducer(state, { type: 'edit', key, saved, changes });

test('a design is unsaved only while it differs from the saved one', () => {
  const changed = edit(emptyDraft, { title: 'New' });
  assert.equal(viewDraft(changed, 'shared', saved).dirty, true);
  assert.equal(viewDraft(edit(changed, { title: 'Back soon' }), 'shared', saved).dirty, false);
  assert.deepEqual(viewDraft(changed, 'app/a', null), { design: null, dirty: false });
});

test('leaving with changes waits for an answer and keeps them until Leave', () => {
  const to = { tab: 'apps' }, asked = draftReducer(edit(emptyDraft, { title: 'New' }), { type: 'leave', dirty: true, to });
  assert.deepEqual(asked.pending, to);
  assert.equal(draftReducer(asked, { type: 'keep' }).draft.design.title, 'New');
  const left = draftReducer(asked, { type: 'discard' });
  assert.deepEqual([left.draft, left.pending], [null, { tab: 'apps', ready: true }]);
  assert.equal(draftReducer(emptyDraft, { type: 'leave', dirty: false, to }).pending.ready, true);
});

test('typing while a save is running is not lost', () => {
  const sent = edit(emptyDraft, { title: 'New' }), typed = edit(sent, { title: 'Newer' });
  assert.equal(draftReducer(typed, { type: 'saved', key: 'shared', design: sent.draft.design }).draft.design.title, 'Newer');
  assert.equal(draftReducer(sent, { type: 'saved', key: 'shared', design: sent.draft.design }).draft, null);
  assert.equal(draftReducer(sent, { type: 'saved', key: 'app/a', design: saved }), sent);
});

test('a field error goes away when that field changes', () => {
  const failed = draftReducer(emptyDraft, { type: 'failed', fields: { title: 'Use 1 to 150 characters.', email: 'Enter an email address, like info@example.com.' } });
  assert.deepEqual(Object.keys(edit(failed, { title: 'x' }).errors), ['email']);
});

test('the saved design is found by its place and a new own design starts unsaved', () => {
  const designs = { shared: saved, own: [{ scope: 'client', id: 'c', design: { title: 'Own' } }] };
  assert.equal(savedDesign(designs, designKey('shared')).title, 'Back soon');
  assert.equal(savedDesign(designs, designKey('client', 'c')).title, 'Own');
  assert.equal(savedDesign(designs, designKey('app', 'a')), null);
  assert.equal(designKey('app', undefined), '');
  const created = draftReducer(emptyDraft, { type: 'create', key: 'app/a', from: saved });
  assert.equal(viewDraft(created, 'app/a', null).dirty, true);
});

test('changing the language swaps only untouched default texts', () => {
  const { en, he } = maintenanceDefaultText;
  assert.deepEqual(languageChange(en, 'he'), { language: 'he', ...he });
  assert.deepEqual(languageChange(he, 'en'), { language: 'en', ...en });
  assert.deepEqual(languageChange(saved, 'he'), { language: 'he' });
});
