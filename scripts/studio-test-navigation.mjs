/** Existing functional regressions use real mode/tab clicks after the workspace redesign.
 * Layout/accessibility assertions belong in smoke-studio-workspace and do not use this helper.
 */
export function studioLocator(page, selector) {
  function wrap(locator) {
    return new Proxy(locator, { get(target, key) {
      if (['click', 'fill', 'selectOption', 'setInputFiles', 'check', 'uncheck', 'scrollIntoViewIfNeeded'].includes(key)) return async (...args) => {
        const route = await target.first().evaluate(e => ({ tool: e.closest('[data-tool]')?.dataset.tool,
          sub: e.closest('[data-page]')?.dataset.page ?? (e.closest('.socket-selector') ? 'model-equipment' : e.closest('.animation-track-picker') ? 'animate-track' : undefined),
          point: e.closest('[data-structure-page]')?.dataset.structurePage,
          part: e.closest('[data-part-page]')?.dataset.partPage,
          library: Boolean(e.closest('.asset-panel')), viewOptions: Boolean(e.closest('#viewport-options')) }));
        if (route.viewOptions && !await target.isVisible()) await page.locator('#viewport-options > summary').click();
        if (route.tool) {
          await page.locator(`[data-open-tool="${route.tool}"]`).click();
          if (route.sub) await page.locator(`[data-open-page="${route.sub}"]`).click();
          if (route.point) await page.locator(`[data-structure-open="${route.point}"]`).click();
          if (route.part) await page.locator(`[data-part-open="${route.part}"]`).click();
        }
        if (route.library && !await target.isVisible()) {
          if (await page.locator('#workspace-close-tool').isVisible()) await page.locator('#workspace-close-tool').click();
          await page.locator('#workspace-library-toggle').click();
        }
        return target[key](...args);
      };
      if (['filter', 'first', 'last', 'nth', 'locator'].includes(key)) return (...args) => wrap(target[key](...args));
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
  return wrap(page.locator(selector));
}
