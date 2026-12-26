import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);

// Optional offline pass. Run an explicitly installed local axe-core against
// the loaded DOM. Do not persist accessible names, content or record IDs.
export async function auditAccess(page) {
  const axe = require(process.env.AXE_MODULE);
  assert(typeof axe.source === 'string' && axe.source.length > 0);
  await page.evaluate(axe.source);
  return page.evaluate(async () => {
    const { testEngine, passes, incomplete, violations } = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      resultTypes: ['violations'],
    });
    return {
      version: testEngine.version,
      passedRules: passes.length,
      manual: incomplete.map((rule) => rule.id),
      violations: violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        count: nodes.length,
        components: [
          ...new Set(
            nodes.map(({ target }) => {
              const el = document.querySelector(target[0]);
              return [el?.parentElement?.classList[0], el?.localName, el?.classList[0]].filter(Boolean).join('.');
            }),
          ),
        ],
      })),
    };
  });
}
