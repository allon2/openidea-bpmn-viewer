// PR #409 审核 P2 回归测试：外部修改文档后：
//   1) 干净的预览必须跟随新文档、保持干净（无「文档已在别处修改」冲突提示，
//      保存按钮应禁用、无 * 标记）；
//   2) 有未写回改动的预览必须保留改动，并给出冲突提示。
//
// app.js 是 IIFE 且依赖完整 DOM；用 jsdom（安装在 ../.tmp-domtest，不入仓库）
// 直接加载 web/index.html（FromFile），注入 openidea.document stub 后执行
// web/app.js，通过 document.get / onChange 驱动 load() 的两条路径。
//
// 运行：node --test tests/load_external_change.test.js
//      （需先 npm install --prefix ../.tmp-domtest jsdom）
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const require = createRequire(path.join(repo, ".tmp-domtest-noop.js"));
const { JSDOM } = require(path.join(repo, "../.tmp-domtest/node_modules/jsdom"));

const appSrc = readFileSync(path.join(repo, "web/app.js"), "utf8");

async function boot(initialDoc) {
  const dom = await JSDOM.fromFile(path.join(repo, "web/index.html"), {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    resources: undefined, // 不加载 style.css / app.js（后者由测试注入）
  });
  const docState = { ...initialDoc };
  let changeCb = null;
  const w = dom.window;
  w.openidea = {
    document: {
      get: () => Promise.resolve({ text: docState.text, version: docState.version, name: docState.name }),
      replace: (_v, text) => Promise.resolve({ version: docState.version + 1 }),
      onChange: (cb) => { changeCb = cb; },
    },
    onMessage() {},
    postMessage() {},
  };
  w.eval(appSrc);
  w.document.dispatchEvent(new w.Event("DOMContentLoaded", { bubbles: true }));
  return {
    dom, w, docState,
    get statusText() { return w.document.getElementById("status").textContent; },
    get saveDisabled() { return w.document.getElementById("save-doc").disabled; },
    get starHidden() { return w.document.getElementById("dirty-star").classList.contains("hidden"); },
    emitChange(text, version) {
      docState.text = text;
      if (typeof version === "number") docState.version = version;
      assert.ok(changeCb, "init 应已注册 document.onChange");
      changeCb({ text, version: docState.version, name: docState.name });
    },
    showSourceView() {
      // F4 切到源码视图，暴露 #source 的内容
      w.document.dispatchEvent(
        new w.KeyboardEvent("keydown", { key: "F4", bubbles: true })
      );
    },
  };
}

async function flush() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

const DOC_V1 = '<definitions><process id="p1" name="P"><task id="t1" name="Before"/></process></definitions>';
const DOC_V2 = '<definitions><process id="p1" name="P"><task id="t1" name="AfterExternalEdit"/></process></definitions>';

test("init loads the document and the preview starts clean", async () => {
  const t = await boot({ text: DOC_V1, version: 1, name: "a.bpmn" });
  await flush();
  assert.equal(t.saveDisabled, true, "初始应无待写回改动");
  assert.equal(t.starHidden, true, "初始不应有未保存标记");
});

test("clean preview follows external change and stays clean (P2)", async () => {
  const t = await boot({ text: DOC_V1, version: 1, name: "a.bpmn" });
  await flush();

  t.emitChange(DOC_V2, 2);
  await flush();

  // 干净预览：跟随新文档，不报冲突，无 * 标记，保存禁用
  assert.ok(
    !t.statusText.includes("文档已在别处修改"),
    `干净预览不应报冲突，实际: "${t.statusText}"`
  );
  assert.equal(t.saveDisabled, true, "外部修改后干净的预览不应可保存");
  assert.equal(t.starHidden, true, "外部修改后干净的预览不应有未保存标记");
  t.showSourceView();
  assert.equal(
    t.w.document.getElementById("source").value, DOC_V2,
    "干净的预览应跟随外部新文档"
  );
});

test("dirty preview keeps its edits and warns on external change (P2 control)", async () => {
  const t = await boot({ text: DOC_V1, version: 1, name: "a.bpmn" });
  await flush();

  // 在预览中做一处改动（源码视图输入 → scheduleCommit）
  t.showSourceView();
  const sourceEl = t.w.document.getElementById("source");
  const edited = DOC_V1.replace('name="Before"', 'name="EditedInPreview"');
  sourceEl.value = edited;
  sourceEl.dispatchEvent(new t.w.Event("input", { bubbles: true }));
  await flush();
  assert.equal(t.saveDisabled, false, "预览改动后保存按钮应可用");

  // 外部修改到达
  t.emitChange(DOC_V2, 2);
  await flush();

  // 真有未写回改动：保留预览内容，提示冲突
  assert.ok(
    t.statusText.includes("文档已在别处修改"),
    `有未写回改动时应提示冲突，实际: "${t.statusText}"`
  );
  assert.equal(t.saveDisabled, false, "冲突时保存按钮应仍可用");
  assert.equal(
    t.w.document.getElementById("source").value, edited,
    "冲突时预览内容（含本地改动）应保留"
  );
});
