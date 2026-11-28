'use strict';

/* ------------------------------------------------------------------
   Language of the page, chosen when the page is built (not on the page):
     python3 tools/flash.py --lang de        (or build_web_page.py --lang de)
   English is the default. Only the chosen language goes onto the board:
   tools/build_web_page.py puts in front of this file
     const PAGE_LANG = 'de';   const PAGE_TEXT = { ... web/lang/de.js ... };
   (for English an empty PAGE_TEXT).
   The page itself is written in English; tr() looks an English text up in
   PAGE_TEXT and gives the translation back (the English text when it is
   missing). {0}, {1} ... are filled in with the values given after the text:
     tr('Copied {0} x {1} pixels.', w, h)
   The text of index.html (text, title, aria-label, placeholder) is
   translated once when the page loads (translatePage), an element with
   data-i18n='key' gets the text PAGE_TEXT[key] instead. The English names
   stay the keys of what is saved (module order, collapsed modules, drawings).
------------------------------------------------------------------- */

document.documentElement.lang = PAGE_LANG;

function normText(text) { return String(text).replace(/\s+/g, ' ').trim(); }

// the same list with the white space of the keys made even, for the text of index.html
const PAGE_TEXT_NORMALIZED = new Map(Object.keys(PAGE_TEXT).map(key => [normText(key), PAGE_TEXT[key]]));

// English text (+ values for {0}, {1} ...) -> the text in the language of the page
function tr(text, ...args) {
  let out = text === undefined || text === null ? '' : String(text);
  const translated = Object.prototype.hasOwnProperty.call(PAGE_TEXT, out) ? PAGE_TEXT[out] : PAGE_TEXT_NORMALIZED.get(normText(out));
  if (translated !== undefined) out = translated;
  return args.length ? out.replace(/\{(\d+)\}/g, (all, i) => (i < args.length ? String(args[i]) : all)) : out;
}

// the static text of the page: text nodes, title, aria-label, placeholder, optgroup labels
function translatePage(root) {
  if (!PAGE_TEXT_NORMALIZED.size) return;   // English
  for (const el of root.querySelectorAll('[data-i18n]')) {
    if (PAGE_TEXT[el.dataset.i18n] !== undefined) el.textContent = PAGE_TEXT[el.dataset.i18n];
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentNode.closest('script, style, [data-i18n]')) continue;
    const key = normText(node.nodeValue);
    if (!key) continue;
    const translated = PAGE_TEXT_NORMALIZED.get(key);
    if (translated === undefined) continue;
    const [, before, after] = node.nodeValue.match(/^(\s*)[\s\S]*?(\s*)$/);
    node.nodeValue = before + translated + after;
  }
  for (const el of root.querySelectorAll('[title], [aria-label], [placeholder], optgroup[label]')) {
    for (const attr of ['title', 'aria-label', 'placeholder', 'label']) {
      if (!el.hasAttribute(attr) || (attr === 'label' && el.tagName !== 'OPTGROUP')) continue;
      const translated = PAGE_TEXT_NORMALIZED.get(normText(el.getAttribute(attr)));
      if (translated !== undefined) el.setAttribute(attr, translated);
    }
  }
}

translatePage(document.body);
