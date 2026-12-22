import axe from 'axe-core';

/** Scan the current test window. Keep the selectors and reasons for manual checks. */
export async function scanAccessibility(cdp) {
  return cdp.evaluate(`(async () => {
    // Wait for page transitions. Keep infinite animations in the report.
    const settled = async () => {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const finite = document.getAnimations().filter(animation =>
        Number.isFinite(animation.effect?.getComputedTiming().endTime)
      );
      await Promise.allSettled(finite.map(animation => animation.finished));
    };
    await Promise.race([settled(), new Promise(resolve => setTimeout(resolve, 1500))]);
    const previous = window.axe;
    try {
      ${axe.source}
      const results = await window.axe.run(document, {
        preload: false,
        resultTypes: ['violations', 'incomplete'],
      });

      const summarize = ({id, impact, help, helpUrl, nodes}) => ({
        id, impact, help, helpUrl,
        nodes: nodes.map(({target, failureSummary}) => ({target, failureSummary})),
      });

      return {
        version: results.testEngine.version,
        mode: document.documentElement.dataset.colorMode,
        reducedMotion: document.documentElement.hasAttribute('data-reduced-motion'),
        animations: document.getAnimations()
          .filter(animation => animation.playState === 'running')
          .map(animation => animation.animationName ?? animation.transitionProperty ?? 'script'),
        passed: results.passes.map(rule => rule.id),
        violations: results.violations.map(summarize),
        incomplete: results.incomplete.map(summarize),
      };
    } finally {
      if (previous === undefined) delete window.axe;
      else window.axe = previous;
    }
  })()`);
}
