import { expect, test } from 'bun:test';
import { evaluate } from '@mdx-js/mdx';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';
import * as runtime from 'react/jsx-runtime';
import { encodeProseText } from './index';

const html = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

// Check meaning with the real parser, not merely our preferred escaping syntax.
for (const format of ['md', 'mdx'] as const) {
  for (const text of ['1. first', '2) second', '&copy; &#123;', '    indented prose', '\tindented prose', '*bold* and `code`', '<Counter /> {2 + 2}', '# title', '> quote']) {
    test(`${format} edited prose renders literally: ${JSON.stringify(text)}`, async () => {
      const module = await evaluate(encodeProseText(text, format), { ...runtime, format });
      expect(renderToStaticMarkup(createElement(module.default))).toBe(`<p>${html(text)}</p>`);
    });
  }
}

// The link is Markdown's own; the words are exactly the ones written.
for (const format of ['md', 'mdx'] as const) {
  for (const text of ['https://my-site.com/a_b*c?d=1&e=2#f', 'www.example.com/~me!', '<https://example.com>', 'https://example.com/a|b_c', 'https://example.com/{id}', 'https://example.com/&copy;', 'http://my_host:80/a_b', 'first_last@example.com', '<a href="https://a.com/x">https://a.com/x</a>', 'www._https://a.com[*]']) {
    test(`${format} edited prose keeps an address: ${text}`, async () => {
      const module = await evaluate(encodeProseText(text, format), { ...runtime, format, remarkPlugins: [remarkGfm] });
      expect(renderToStaticMarkup(createElement(module.default)).replace(/<\/?(?:p|a)[^>]*>/g, '')).toBe(html(text));
    });
  }
}
