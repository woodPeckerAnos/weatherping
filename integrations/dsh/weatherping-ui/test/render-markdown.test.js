import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { renderMarkdown } from '../assets/session/lib/render-markdown.js';

test('markdown renders compact block and inline typography', () => {
  const html = renderMarkdown('# 标题\n\n**已创建** `rain` [来源](https://example.com)\n\n- 第一项\n- 第二项');
  assert.match(html, /<h1 class="wp-md-h wp-md-h1">标题<\/h1>/);
  assert.match(html, /<strong>已创建<\/strong>/);
  assert.match(html, /<code>rain<\/code>/);
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">来源<\/a>/);
  assert.equal((html.match(/<li>/g) || []).length, 2);
});

test('markdown escapes raw HTML and rejects non-http link schemes', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> [危险](javascript:alert(1)) [文件](file:///etc/passwd)');
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes('href="file:'));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('streaming markdown tolerates unclosed fences and emphasis', () => {
  const fence = renderMarkdown('```json\n{"rule":"rain"}');
  assert.match(fence, /^<pre class="wp-md-pre"><code data-lang="json">/);
  assert.match(fence, /\{&quot;rule&quot;:&quot;rain&quot;\}/);
  assert.doesNotThrow(() => renderMarkdown('**尚未闭合\n\n`code'));
  assert.match(renderMarkdown('**尚未闭合'), /\*\*尚未闭合/);
});

test('markdown supports quotes, tables and code without raw injection', () => {
  const html = renderMarkdown('> 注意\n\n| 要素 | 值 |\n| --- | --- |\n| 气温 | **20°C** |\n\n```html\n<script>alert(1)</script>\n```');
  assert.match(html, /wp-md-quote/);
  assert.match(html, /wp-md-table/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(!html.includes('<script>'));
});

test('unrecognized block-like lines always make progress instead of freezing streaming UI', () => {
  const moduleUrl = new URL('../assets/session/lib/render-markdown.js', import.meta.url).href;
  const program = `
    import { renderMarkdown } from ${JSON.stringify(moduleUrl)};
    const samples = ['\`\`\`c++\\nint main() {}', '\`\`\`js extra\\nconst x = 1;', '#### '];
    for (const sample of samples) console.log(JSON.stringify(renderMarkdown(sample)));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8', timeout: 2000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  const outputs = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(outputs.length, 3);
  assert.match(outputs[0], /\`\`\`c\+\+/);
  assert.match(outputs[0], /int main\(\) \{\}/);
  assert.match(outputs[1], /\`\`\`js extra/);
  assert.match(outputs[2], /####/);
});
