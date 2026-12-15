import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractUserText,
  hasVisibleContent,
  normalizeHistory,
  queueText,
  syncDerived,
} from './messages.ts';

const NOTE = '[Image: original 1206x2622, displayed at 920x2000. Multiply coordinates by 1.31 to map to original image.]';

test('extractUserText hides the harness image-resize note so optimistic bubbles still match', () => {
  assert.equal(extractUserText([{ type: 'text', text: `hello\n\n${NOTE}` }]), 'hello');
  assert.equal(extractUserText(`hello ${NOTE}`), 'hello');
  assert.equal(extractUserText([{ type: 'text', text: NOTE }]), '');
});

test('queueText accepts strings, {text}, and content blocks', () => {
  assert.equal(queueText(`  hi ${NOTE} `), 'hi');
  assert.equal(queueText({ text: 'hey' }), 'hey');
  assert.equal(queueText({ content: [{ type: 'text', text: 'yo' }] }), 'yo');
  assert.equal(queueText(null), '');
});

test('normalizeHistory keeps thinking / tool calls in the order they happened and attaches results', () => {
  const msgs = normalizeHistory([
    { role: 'user', content: 'go' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'first' },
        { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
        { type: 'thinking', thinking: 'second' },
        { type: 'toolCall', id: 't2', name: 'read', arguments: {} },
        { type: 'text', text: 'done' },
      ],
    },
    { role: 'toolResult', toolCallId: 't1', content: [{ type: 'text', text: 'out' }], isError: false },
    { role: 'toolResult', toolCallId: 't2', content: [{ type: 'text', text: 'boom' }], isError: true },
  ]);
  assert.equal(msgs.length, 2);
  const a = msgs[1];
  assert.deepEqual(
    a.blocks?.map((b) => b.type),
    ['thinking', 'toolCall', 'thinking', 'toolCall', 'text'],
  );
  assert.equal(a.toolCalls?.[0].result, 'out');
  assert.equal(a.toolCalls?.[1].isError, true);
});

test('syncDerived rebuilds text/thinking from blocks; hasVisibleContent ignores empty assistants', () => {
  const m = syncDerived({
    id: 'x',
    role: 'assistant',
    text: '',
    blocks: [
      { type: 'thinking', text: 'a' },
      { type: 'text', text: 'b' },
      { type: 'thinking', text: 'c' },
    ],
  });
  assert.equal(m.text, 'b');
  assert.equal(m.thinking, 'a\nc');
  assert.equal(hasVisibleContent({ id: 'y', role: 'assistant', text: '' }), false);
  assert.equal(hasVisibleContent(m), true);
});
