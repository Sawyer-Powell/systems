import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderMarkdown } from './markdown.ts';

test('raw HTML is escaped, not executed', () => {
  const html = renderMarkdown('<img src=x onerror="alert(1)"> and <script>alert(1)</script>');
  assert.ok(!/<img|<script/i.test(html), html);
  assert.ok(html.includes('&lt;img'));
});

test('javascript: and data: links lose their href; safe links open in a new tab safely', () => {
  assert.ok(!/href="javascript:/i.test(renderMarkdown('[x](javascript:alert(1))')));
  assert.ok(!/href="data:/i.test(renderMarkdown('[x](data:text/html;base64,AAAA)')));
  const ok = renderMarkdown('[docs](https://example.com/a?b=1&c=2)');
  assert.ok(ok.includes('href="https://example.com/a?b=1&amp;c=2"'), ok);
  assert.ok(ok.includes('rel="noopener noreferrer"') && ok.includes('target="_blank"'));
});

test('images never become <img>', () => {
  assert.ok(!/<img/i.test(renderMarkdown('![alt](https://evil.example/pixel.png)')));
});

test('normal markdown still renders', () => {
  const html = renderMarkdown('**bold** `code`\n\n- a\n- b');
  assert.ok(html.includes('<strong>bold</strong>') && html.includes('<code>code</code>') && html.includes('<li>'));
});
