const { after, afterEach, before, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const puppeteer = require("puppeteer");

const extensionPath = path.resolve(__dirname, "..", ".output", "chrome-mv3");
const extensionId = unpackedExtensionId(extensionPath);
let browser;

function unpackedExtensionId(dir) {
  const hash = crypto.createHash("sha256").update(dir).digest();
  return Array.from(hash.subarray(0, 16), (byte) =>
    String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))
  ).join("");
}

before(async () => {
  browser = await puppeteer.launch({
    headless: true,
    enableExtensions: [extensionPath],
    args: process.env.CI ? ["--no-sandbox"] : [],
  });
});

after(async () => {
  await browser?.close();
});

afterEach(async () => {
  if (browser) await setExtensionEnabled(true);
});

async function serveSubstackFixture(page, body, pathname = "/post") {
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.url().startsWith("https://test.substack.com/")) {
      request.respond({
        contentType: "text/html",
        body: `<!doctype html><html><body>${body}</body></html>`,
      });
      return;
    }

    request.continue();
  });
  await page.goto(`https://test.substack.com${pathname}`, { waitUntil: "domcontentloaded" });
}

async function setExtensionEnabled(enabled) {
  const page = await browser.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: "domcontentloaded",
    });
    await page.evaluate(async (value) => {
      await chrome.storage.sync.set({ enabled: value });
    }, enabled);
  } finally {
    await page.close();
  }
}

async function waitForIdle(ms = 500) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("generated manifest preserves the extension contract", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "DOMstack");
  assert.equal(manifest.version, require("../package.json").version);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.host_permissions, ["*://*.substack.com/*"]);
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.deepEqual(manifest.icons, {
    16: "icons/icon16.png",
    48: "icons/icon48.png",
    128: "icons/icon128.png",
  });
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ["*://*.substack.com/*"]);
  assert.equal(manifest.content_scripts[0].run_at, "document_idle");
});

test("dismisses a recognized Substack interstitial", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Pledge your support</h1>
         <button onclick="document.querySelector('#prompt').remove()">No thanks</button>
       </div>`
    );

    await page.waitForFunction(() => !document.querySelector("#prompt"));
    assert.equal(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("never follows an off-site or script link from a recognized prompt", async () => {
  const page = await browser.newPage();
  try {
    const offSiteRequests = [];
    page.on("request", (request) => {
      if (!request.url().startsWith("https://test.substack.com/")) {
        offSiteRequests.push(request.url());
      }
    });

    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Pledge your support</h1>
         <a href="https://example.invalid/login">No thanks</a>
         <a href="javascript:window.__clicked = true">Maybe later</a>
       </div>`
    );

    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(page.url(), "https://test.substack.com/post");
    assert.deepEqual(offSiteRequests, []);
    assert.equal(await page.evaluate(() => window.__clicked), undefined);
    assert.notEqual(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("blocks dismiss links that resolve off-site against the page base URL", async () => {
  const page = await browser.newPage();
  try {
    await page.evaluateOnNewDocument(() => {
      window.__dismissClicks = [];
      document.addEventListener("click", (event) => {
        event.preventDefault();
        window.__dismissClicks.push(event.target.getAttribute("href"));
      });
    });

    await serveSubstackFixture(
      page,
      `<base href="https://example.invalid/">
       <div role="dialog">
         <h1>Pledge your support</h1>
         <a href="/p/next">No thanks</a>
         <a href="">Skip</a>
         <a href="#later">Maybe later</a>
       </div>`
    );

    assert.equal(await page.evaluate(() => document.baseURI), "https://example.invalid/");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await page.evaluate(() => window.__dismissClicks), []);
  } finally {
    await page.close();
  }
});

test("still follows a same-site skip link from a recognized prompt", async () => {
  const page = await browser.newPage();
  try {
    await Promise.all([
      page.waitForRequest("https://test.substack.com/p/next", { timeout: 5000 }),
      serveSubstackFixture(
        page,
        `<div role="dialog" id="prompt">
           <h1>Pledge your support</h1>
           <a href="/p/next">No thanks</a>
         </div>`
      ),
    ]);
  } finally {
    await page.close();
  }
});

test("leaves unrelated Substack dialogs alone", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="settings">
         <h1>Account settings</h1>
         <button>Close</button>
       </div>`
    );

    await new Promise((resolve) => setTimeout(resolve, 500));
    const visible = await page.$eval("#settings", (element) => {
      const style = getComputedStyle(element);
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        element.getClientRects().length > 0
      );
    });
    assert.equal(visible, true);
  } finally {
    await page.close();
  }
});

test("uses the backdrop fallback for a recognized prompt without a button", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt" style="position:fixed;inset:0"
            onclick="this.remove()">
         <h1>Get the Substack app</h1>
       </div>`
    );

    await page.waitForFunction(() => !document.querySelector("#prompt"));
    assert.equal(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

for (const [name, heading, dismissText] of [
  ["recommendation selection", "Get QC's recommendations", "Skip"],
  ["publication recommendation", "Do you want to recommend Thicket Forte?", "Skip for now"],
  ["subscription sharing", "Spread the word", "Maybe later"],
]) {
  test(`skips the full-page ${name} subscribe step`, async () => {
    const page = await browser.newPage();
    try {
      await serveSubstackFixture(
        page,
        `<main id="step">
           <h1>${heading}</h1>
           <button onclick="document.querySelector('#step').remove()">${dismissText}</button>
         </main>`,
        "/subscribe?utm_source=test"
      );

      await page.waitForFunction(() => !document.querySelector("#step"));
      assert.equal(await page.$("#step"), null);
    } finally {
      await page.close();
    }
  });
}

test("does not click a page-level skip outside the subscribe flow", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<main id="article">
         <h1>Spread the word</h1>
         <button onclick="document.querySelector('#article').remove()">Maybe later</button>
       </main>`
    );

    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.notEqual(await page.$("#article"), null);
  } finally {
    await page.close();
  }
});

test("content script caches the enabled flag and listens for storage changes", () => {
  const source = fs.readFileSync(path.join(extensionPath, "content-scripts", "content.js"), "utf8");

  assert.match(source, /storage\.onChanged/);
  assert.equal([...source.matchAll(/storage\.sync\.get/g)].length, 1);
  assert.match(
    source,
    /\[class\*="modal" i\], \[class\*="overlay" i\], \[class\*="dialog" i\], \[class\*="popup" i\], \[class\*="interstitial" i\], \[class\*="prompt" i\], \[role="dialog"\], \[role="alertdialog"\], dialog\[open\]/
  );
});

test("does not dismiss prompts while the extension is disabled", async () => {
  await setExtensionEnabled(false);
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Pledge your support</h1>
         <button onclick="document.querySelector('#prompt').remove()">No thanks</button>
       </div>`
    );

    await waitForIdle();
    assert.notEqual(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("starts dismissing after storage enables the extension", async () => {
  await setExtensionEnabled(false);
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Pledge your support</h1>
         <button onclick="document.querySelector('#prompt').remove()">No thanks</button>
       </div>`
    );

    await waitForIdle();
    assert.notEqual(await page.$("#prompt"), null);

    await setExtensionEnabled(true);
    await page.waitForFunction(() => !document.querySelector("#prompt"));
    assert.equal(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("stops dismissing after storage disables the extension", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(page, `<main id="article"><h1>Latest post</h1></main>`);
    await setExtensionEnabled(false);

    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog" id="prompt">
           <h1>Pledge your support</h1>
           <button onclick="document.querySelector('#prompt').remove()">No thanks</button>
         </div>`
      );
    });

    await waitForIdle();
    assert.notEqual(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("dismisses an interstitial inserted after the initial sweep", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(page, `<main id="article"><h1>Latest post</h1></main>`);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog" id="prompt">
           <h1>Pledge your support</h1>
           <button onclick="document.querySelector('#prompt').remove()">No thanks</button>
         </div>`
      );
    });

    await page.waitForFunction(() => !document.querySelector("#prompt"));
    assert.equal(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("does not click a reused dialog after an in-flight prompt changes", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Pledge your support</h1>
         <button id="dismiss">No thanks</button>
       </div>
       <script>
         window.__clicks = [];
         const prompt = document.querySelector("#prompt");
         function bindDismiss() {
           const button = document.querySelector("#dismiss");
           button.addEventListener("click", () => {
             window.__clicks.push(prompt.querySelector("h1").textContent);
             prompt.innerHTML = "<h1>Account settings</h1><button id='dismiss'>Close</button>";
             bindDismiss();
           });
         }
         bindDismiss();
         setTimeout(() => {
           prompt.querySelector("h1").insertAdjacentText("beforeend", " now");
         }, 20);
       </script>`
    );

    await waitForIdle(800);
    assert.deepEqual(await page.evaluate(() => window.__clicks), ["Pledge your support now"]);
    assert.equal(
      await page.$eval("#prompt h1", (heading) => heading.textContent),
      "Account settings"
    );
  } finally {
    await page.close();
  }
});

test("dismisses a reused dialog after its text changes to a prompt", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Account settings</h1>
         <button>Close</button>
       </div>`
    );

    await waitForIdle();
    assert.notEqual(await page.$("#prompt"), null);

    await page.evaluate(() => {
      document.querySelector("#prompt").innerHTML = `
        <h1>Pledge your support</h1>
        <button onclick="document.querySelector('#prompt').remove()">No thanks</button>
      `;
    });

    await page.waitForFunction(() => !document.querySelector("#prompt"));
    assert.equal(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("dismisses a skip control inserted into an existing prompt", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div role="dialog" id="prompt">
         <h1>Pledge your support</h1>
       </div>`
    );

    await waitForIdle(250);
    assert.notEqual(await page.$("#prompt"), null);

    await page.evaluate(() => {
      const button = document.createElement("button");
      button.textContent = "No thanks";
      button.addEventListener("click", () => document.querySelector("#prompt")?.remove());
      document.querySelector("#prompt").append(button);
    });

    await page.waitForFunction(() => !document.querySelector("#prompt"));
    assert.equal(await page.$("#prompt"), null);
  } finally {
    await page.close();
  }
});

test("skips a subscribe-flow control inside an onboarding wrapper", async () => {
  const page = await browser.newPage();
  try {
    await serveSubstackFixture(
      page,
      `<div class="onboarding" id="flow">
         <h1>Pledge your support</h1>
         <button onclick="document.querySelector('#flow').remove()">Skip</button>
       </div>`
    );

    await page.waitForFunction(() => !document.querySelector("#flow"));
    assert.equal(await page.$("#flow"), null);
  } finally {
    await page.close();
  }
});

test("popup loads, persists its toggle, and reloads matching tabs", async () => {
  const files = new Map();
  for (const entry of fs.readdirSync(extensionPath, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;

    const filePath = path.join(entry.parentPath, entry.name);
    const relativePath = path.relative(extensionPath, filePath);
    const urlPath = "/" + relativePath.split(path.sep).map(encodeURIComponent).join("/");
    files.set(urlPath, fs.readFileSync(filePath));
  }

  const popupBrowser = await puppeteer.launch({
    headless: true,
    args: process.env.CI ? ["--no-sandbox"] : [],
  });
  const server = http.createServer((request, response) => {
    const parsedUrl = URL.parse(request.url ?? "/", "http://127.0.0.1");
    if (!parsedUrl) {
      response.writeHead(400);
      response.end();
      return;
    }

    const requestPath = parsedUrl.pathname === "/" ? "/popup.html" : parsedUrl.pathname;
    const file = files.get(requestPath);
    if (!file) {
      response.writeHead(404);
      response.end();
      return;
    }

    const contentType = requestPath.endsWith(".js")
      ? "text/javascript"
      : requestPath.endsWith(".css")
        ? "text/css"
        : requestPath.endsWith(".png")
          ? "image/png"
          : "text/html";
    response.writeHead(200, { "Content-Type": contentType });
    response.end(file);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const page = await popupBrowser.newPage();
  try {
    await page.evaluateOnNewDocument(() => {
      window.__domstackTest = { enabled: false, reloads: [] };
      window.chrome = {
        storage: {
          sync: {
            get(defaults, callback) {
              callback({ enabled: window.__domstackTest.enabled ?? defaults.enabled });
            },
            set(values, callback) {
              window.__domstackTest.enabled = values.enabled;
              callback();
            },
          },
        },
        tabs: {
          query(_query, callback) {
            callback([{ id: 42 }]);
          },
          reload(id) {
            window.__domstackTest.reloads.push(id);
          },
        },
      };
    });

    const address = server.address();
    await page.goto(`http://127.0.0.1:${address.port}/popup.html`, {
      waitUntil: "networkidle0",
    });
    await page.waitForFunction(() =>
      document.querySelector("#status")?.textContent.includes("Paused")
    );
    await page.click("label.toggle");
    await page.waitForFunction(() =>
      document.querySelector("#status")?.textContent.includes("Active")
    );

    const state = await page.evaluate(() => window.__domstackTest);
    assert.deepEqual(state, { enabled: true, reloads: [42] });
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await popupBrowser.close();
  }
});
