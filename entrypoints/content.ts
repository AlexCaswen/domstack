/**
 * DOMstack — auto-dismiss Substack's subscribe-flow interruptions.
 *
 * Strategy:
 *  1. This script watches the DOM for dynamically injected modals and
 *     auto-clicks dismiss/skip/no-thanks buttons by text content,
 *     which is far more resilient than class-name selectors.
 *  2. A small delay before clicking avoids race conditions where the
 *     modal's own JS hasn't finished binding handlers yet.
 */

export default defineContentScript({
  matches: ["*://*.substack.com/*"],
  runAt: "document_idle",
  main() {
    const CLICK_DELAY_MS = 150;
    const DEBOUNCE_MS = 100;

    // ── Dismiss-button text patterns ──────────────────────────────────
    // Lowercase, tested with includes() against the trimmed innerText of
    // <button> and <a> elements inside detected modals.
    const DISMISS_TEXTS = [
      "no thanks",
      "no, thanks",
      "maybe later",
      "not now",
      "skip",
      "continue without",
      "i'll do this later",
      "i'll pass",
      "dismiss",
      "close",
      "not right now",
      "remind me later",
      "skip for now",
    ];

    // ── Modal-content indicators ──────────────────────────────────────
    // If a modal/overlay's text includes any of these, it's a target.
    const MODAL_INDICATORS = [
      "pledge your support",
      "pledge to",
      "share on twitter",
      "share on x",
      "share this post",
      "tell your friends",
      "share with friends",
      "tweet this",
      "post to x",
      "spread the word",
      "why did you subscribe",
      "get the app",
      "get the substack app",
      "download the app",
      "download the substack app",
      "subscribe to more",
      "recommendations for you",
      "you might also like",
    ];

    // Full-page prompts shown only during Substack's /subscribe onboarding flow.
    const SUBSCRIBE_PAGE_INDICATORS = [
      "subscribe for free to",
      "do you want to recommend",
      "spread the word",
    ];

    // Combined so each sweep walks the document once instead of nine times.
    const MODAL_SELECTOR = [
      '[class*="modal" i]',
      '[class*="overlay" i]',
      '[class*="dialog" i]',
      '[class*="popup" i]',
      '[class*="interstitial" i]',
      '[class*="prompt" i]',
      '[role="dialog"]',
      '[role="alertdialog"]',
      "dialog[open]",
    ].join(", ");

    // Broader than MODAL_SELECTOR: subscribe-flow skip controls may sit in
    // flow/onboarding wrappers that are not themselves treated as modals.
    const FLOW_ROOT_SELECTOR = [
      '[class*="modal"]',
      '[class*="overlay"]',
      '[class*="dialog"]',
      '[class*="prompt"]',
      '[class*="flow"]',
      '[class*="onboarding"]',
      '[role="dialog"]',
    ].join(", ");

    const FLOW_SKIP_TEXTS = new Set([
      "no thanks",
      "no, thanks",
      "skip",
      "skip for now",
      "maybe later",
    ]);

    // ── Enabled-state cache ───────────────────────────────────────────
    // Read chrome.storage.sync once, then keep the flag in memory and
    // refresh it from storage change events so sweeps stay synchronous.

    let enabled = true;
    let enabledGeneration = 0;

    function readEnabledFlag(value: unknown): boolean {
      return value === undefined ? true : Boolean(value);
    }

    function loadEnabled(): Promise<void> {
      return new Promise((resolve) => {
        if (!chrome?.storage?.sync) {
          enabled = true;
          resolve();
          return;
        }

        const generation = enabledGeneration;
        chrome.storage.sync.get({ enabled: true }, (result) => {
          if (generation === enabledGeneration) {
            enabled = Boolean(result.enabled);
          }
          resolve();
        });
      });
    }

    function watchEnabled(): void {
      if (!chrome?.storage?.onChanged) return;

      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "sync" || !("enabled" in changes)) return;

        enabledGeneration += 1;
        enabled = readEnabledFlag(changes.enabled.newValue);
        if (enabled) debouncedSweep();
      });
    }

    // ── Utility ───────────────────────────────────────────────────────

    /** Normalise text for matching. */
    function norm(s: string | null | undefined): string {
      return (s || "").toLowerCase().trim().replace(/\s+/g, " ");
    }

    function contentKey(el: HTMLElement): string {
      return norm(el.innerText || el.textContent);
    }

    /** Check rendered visibility without rejecting fixed-position elements. */
    function isVisible(el: HTMLElement): boolean {
      const style = getComputedStyle(el);
      return (
        style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0
      );
    }

    function isSafeToClick(el: HTMLElement): boolean {
      const link = el.closest("a");
      if (!link) return true;
      if (link.hasAttribute("download")) return false;

      const href = link.getAttribute("href");
      if (href === null) return true;

      try {
        const { protocol, hostname } = new URL(href, document.baseURI);
        return (
          (protocol === "http:" || protocol === "https:") &&
          (hostname === "substack.com" || hostname.endsWith(".substack.com"))
        );
      } catch {
        return false;
      }
    }

    /** Find the best dismiss button inside an element. */
    function findDismissButton(container: HTMLElement): HTMLElement | null {
      const candidates = container.querySelectorAll<HTMLElement>(
        'button, a, [role="button"], [class*="dismiss"], [class*="close"], [class*="skip"]'
      );
      for (const el of candidates) {
        if (!isSafeToClick(el)) continue;
        const text = norm(el.innerText || el.textContent);
        const aria = norm(el.getAttribute("aria-label") || "");
        const title = norm(el.getAttribute("title") || "");

        // Check text content
        for (const pattern of DISMISS_TEXTS) {
          if (text.includes(pattern) || aria.includes(pattern) || title.includes(pattern)) {
            return el;
          }
        }

        // Fallback: × close button (common pattern)
        if (text === "×" || text === "✕" || text === "x" || aria === "close" || title === "close") {
          return el;
        }
      }
      return null;
    }

    /** Check if an element looks like a Substack interstitial modal. */
    function isTargetModal(el: HTMLElement): boolean {
      const text = contentKey(el);
      return MODAL_INDICATORS.some((indicator) => text.includes(indicator));
    }

    /** Check for a recognized full-page prompt on Substack's subscribe route. */
    function isTargetSubscribePage(): boolean {
      const path = location.pathname.replace(/\/+$/, "") || "/";
      if (path !== "/subscribe") return false;

      const headingText = norm(
        Array.from(document.querySelectorAll<HTMLElement>("h1, h2, h3"))
          .map((heading) => heading.innerText || heading.textContent)
          .join(" ")
      );

      return (
        SUBSCRIBE_PAGE_INDICATORS.some((indicator) => headingText.includes(indicator)) ||
        /get .+ recommendations/.test(headingText)
      );
    }

    /**
     * Detect modal containers. Substack uses a few patterns:
     *  - Pencraft overlay modules (class contains "overlay" or "modal")
     *  - Fixed/absolute positioned full-viewport divs with backdrop
     *  - Dialog elements
     */
    function findModals(): HTMLElement[] {
      const results: HTMLElement[] = [];

      try {
        for (const el of document.querySelectorAll<HTMLElement>(MODAL_SELECTOR)) {
          if (isVisible(el)) results.push(el);
        }
      } catch (_) {
        // Selector may not be valid in all contexts
      }

      return results;
    }

    // ── Core dismiss logic ────────────────────────────────────────────
    // Pending clicks are tracked separately from completed content keys so
    // a text change during the click delay cannot queue a second dismiss.
    // After a click lands, a reused dialog is eligible again only when its
    // text no longer matches the prompt we already handled.

    const dismissed = new WeakMap<HTMLElement, string>();
    const pending = new WeakSet<HTMLElement>();

    function alreadyHandled(el: HTMLElement): boolean {
      if (pending.has(el)) return true;
      const previous = dismissed.get(el);
      return previous !== undefined && previous === contentKey(el);
    }

    function markHandled(el: HTMLElement): void {
      dismissed.set(el, contentKey(el));
    }

    function sweep() {
      const modals = findModals();
      for (const modal of modals) {
        if (alreadyHandled(modal)) continue;
        if (!isTargetModal(modal)) continue;

        const btn = findDismissButton(modal);
        if (btn) {
          pending.add(modal);
          setTimeout(() => {
            pending.delete(modal);
            if (!enabled) return;

            if (!modal.isConnected || !isTargetModal(modal)) return;

            if (btn.isConnected && isSafeToClick(btn)) {
              btn.click();
              markHandled(modal);
              console.log("[DOMstack] Dismissed:", contentKey(modal).slice(0, 80));
            } else {
              debouncedSweep();
            }
          }, CLICK_DELAY_MS);
        } else {
          tryBackdropDismiss(modal);
        }
      }
    }

    // ── Backdrop click fallback ───────────────────────────────────────
    // Some Substack modals don't have a visible dismiss button — clicking
    // outside the inner card (on the backdrop) closes them.

    function tryBackdropDismiss(modal: HTMLElement): void {
      if (alreadyHandled(modal) || !isSafeToClick(modal)) return;

      // Look for backdrop / overlay siblings or parent
      const style = getComputedStyle(modal);
      if (
        style.position === "fixed" &&
        (style.inset === "0px" ||
          (style.top === "0px" &&
            style.left === "0px" &&
            style.width === "100%" &&
            style.height === "100%"))
      ) {
        pending.add(modal);
        setTimeout(() => {
          pending.delete(modal);
          if (!enabled) return;

          if (modal.isConnected && isSafeToClick(modal) && isTargetModal(modal)) {
            modal.click(); // click backdrop
            markHandled(modal);
            console.log("[DOMstack] Backdrop-dismissed modal");
          } else if (modal.isConnected && isTargetModal(modal)) {
            debouncedSweep();
          }
        }, CLICK_DELAY_MS);
      }
    }

    // ── Subscribe-flow specific ───────────────────────────────────────
    // After entering an email, Substack chains several screens.
    // This catches the "continue" / "skip" links that appear between them.

    function collectFlowControls(targetSubscribePage: boolean): HTMLElement[] {
      if (targetSubscribePage) {
        return Array.from(document.querySelectorAll<HTMLElement>("a, button"));
      }

      const seen = new Set<HTMLElement>();
      const controls: HTMLElement[] = [];
      for (const root of document.querySelectorAll<HTMLElement>(FLOW_ROOT_SELECTOR)) {
        for (const el of root.querySelectorAll<HTMLElement>("a, button")) {
          if (seen.has(el)) continue;
          seen.add(el);
          controls.push(el);
        }
      }
      return controls;
    }

    function sweepSubscribeFlow() {
      const targetSubscribePage = isTargetSubscribePage();

      // Look for standalone skip/no-thanks links inside a recognized modal or
      // on a recognized full-page /subscribe onboarding screen.
      for (const el of collectFlowControls(targetSubscribePage)) {
        if (alreadyHandled(el) || !isSafeToClick(el)) continue;
        const text = norm(el.innerText || el.textContent);
        const isSmallSkip = FLOW_SKIP_TEXTS.has(text) && isVisible(el);

        if (isSmallSkip) {
          // Verify it's inside something that looks like a subscribe flow
          const parent = el.closest<HTMLElement>(FLOW_ROOT_SELECTOR);
          if ((parent && isTargetModal(parent)) || targetSubscribePage) {
            pending.add(el);
            setTimeout(() => {
              pending.delete(el);
              if (!enabled) return;

              const currentText = norm(el.innerText || el.textContent);
              const currentParent = el.closest<HTMLElement>(FLOW_ROOT_SELECTOR);
              const stillTarget =
                (currentParent && isTargetModal(currentParent)) || isTargetSubscribePage();
              if (
                !el.isConnected ||
                !isSafeToClick(el) ||
                !FLOW_SKIP_TEXTS.has(currentText) ||
                !isVisible(el) ||
                !stillTarget
              ) {
                if (el.isConnected) debouncedSweep();
                return;
              }

              el.click();
              markHandled(el);
              console.log("[DOMstack] Flow-skipped:", currentText);
            }, CLICK_DELAY_MS);
          }
        }
      }
    }

    function runSweeps() {
      if (!enabled) return;
      sweep();
      sweepSubscribeFlow();
    }

    // ── Observer ──────────────────────────────────────────────────────

    let timer: ReturnType<typeof setTimeout> | undefined;

    function debouncedSweep() {
      if (!enabled) return;
      clearTimeout(timer);
      timer = setTimeout(runSweeps, DEBOUNCE_MS);
    }

    async function init() {
      watchEnabled();
      await loadEnabled();

      if (!enabled) {
        console.log("[DOMstack] Disabled by user.");
      } else {
        runSweeps();
        console.log("[DOMstack] Active — monitoring for interstitials.");
      }

      // Watch for dynamically added modals even while paused so a later
      // enable can dismiss anything that appeared in the meantime.
      const observer = new MutationObserver((mutations) => {
        if (!enabled) return;

        let added = false;
        for (const m of mutations) {
          if (m.addedNodes.length > 0) {
            added = true;
            break;
          }
        }
        if (added) debouncedSweep();
      });

      observer.observe(document.body, { childList: true, subtree: true });
    }

    // ── Boot ──────────────────────────────────────────────────────────

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  },
});
