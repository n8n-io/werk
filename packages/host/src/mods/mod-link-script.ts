/**
 * Part of the script in every mod HTML frame: hands Werk the web links the user activates, since the sandbox blocks a
 * frame from opening them itself. Uses the frame's `request(type, method, payload)`.
 *
 * It only reports. Werk checks on its side that the user pressed something (`mod-gesture.ts` in the desktop app), so a
 * mod that sends the message itself gains nothing. Anchors, relative links and other schemes stay the frame's own.
 */
export const MOD_LINK_SCRIPT = `(function(request) {
    function webLinkOf(e) {
      var link = e.composedPath().find(function(el) {
        return (el.localName === 'a' || el.localName === 'area') && (el.hasAttribute('href') || el.hasAttribute('xlink:href'));
      });
      if (!link || link.isContentEditable) return null;
      var href = (link.getAttribute('href') || link.getAttribute('xlink:href') || '').trim();
      return /^https?:\\/\\//i.test(href) ? { url: href, download: link.hasAttribute('download') } : null;
    }

    function watch(e) {
      var link = e.button < 2 && webLinkOf(e);
      if (!link) return;
      var done = false;
      function follow() {
        if (done || e.defaultPrevented) return;
        done = true;
        e.preventDefault();
        var modified = e.button === 1 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.download;
        request('open-link', null, { url: link.url, modified: modified }).catch(function(err) { console.warn(err.message); });
      }
      // The mod's own handlers may prevent the click, so this comes after the last of them: at the window, or where one
      // of them stopped it (a link in a clickable row). That ends with the handlers there, ours the last added.
      var ended = new AbortController();
      function last(ev) {
        if (ev === e && (ev.currentTarget === window || ev.cancelBubble)) follow();
      }
      e.composedPath().forEach(function(node) {
        node.addEventListener(e.type, last, { signal: ended.signal });
        if (node !== window) node.addEventListener(e.type, last, { capture: true, signal: ended.signal });
      });
      setTimeout(function() { ended.abort(); });
      // No handler runs after one that stops the click at once, or at the window on its way down, so ours can't: a
      // microtask runs once that handler is done, before the browser would act on the click.
      var stopNow = e.stopImmediatePropagation;
      e.stopImmediatePropagation = function() {
        stopNow.call(e);
        queueMicrotask(follow);
      };
      var stop = e.stopPropagation;
      e.stopPropagation = function() {
        stop.call(e);
        if (e.currentTarget === window && e.eventPhase === 1) queueMicrotask(follow);
      };
    }
    window.addEventListener('click', watch, true);
    window.addEventListener('auxclick', watch, true);
    // Werk tells which frame was pressed by its focus, which a mod that prevents mousedown (to drag, say) doesn't get.
    window.addEventListener('mousedown', function(e) { if (webLinkOf(e)) window.focus(); }, true);
  })(request);`;
