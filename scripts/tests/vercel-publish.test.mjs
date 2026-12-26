import test from "node:test";
import assert from "node:assert/strict";
import { checkGitProject, confirmProduction, createGitPreview, promoteGitPreview, vercelRequest } from "../vercel-publish.mjs";
import { checkPreview, fetchPreview } from "../publish-site.mjs";

const sha = "b".repeat(40);
const base = { baseId: "dpl_old", baseSha: "a".repeat(40) };
const previewBuild = {
  id: "dpl_test", name: "blog", readyState: "READY", target: null, projectId: "project",
  url: "blog-preview.vercel.app", meta: { githubCommitSha: sha }, gitSource: { sha },
};
const productionBuild = { ...previewBuild, id: "dpl_production", target: "production" };
const live = (id = base.baseId, commit = base.baseSha) => [
  { body: { targets: { production: { id, readyState: "READY", meta: { githubCommitSha: commit } } } } },
];

async function mockedFetch(responses, action) {
  const original = globalThis.fetch;
  const project = process.env.VERCEL_PROJECT_ID;
  process.env.VERCEL_PROJECT_ID = "project";
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (!responses.length) throw new Error("Unexpected platform request");
    const response = responses.shift();
    return Response.json(response.body, { status: response.status || 200 });
  };
  try { await action(calls); } finally {
    globalThis.fetch = original;
    if (project === undefined) delete process.env.VERCEL_PROJECT_ID;
    else process.env.VERCEL_PROJECT_ID = project;
  }
}

test("private repository and matching Vercel project are required before push", async () => {
  await mockedFetch([
    { body: { id: 7, private: true, permissions: { push: true }, default_branch: "main" } },
    { body: { id: 4, login: "owner" } },
    { body: { name: "blog", link: { type: "github", repoId: 7, productionBranch: "main" }, ...live()[0].body } },
  ], async () => {
    const project = await checkGitProject({ owner: "owner", name: "blog" });
    assert.equal(project.repoId, "7");
    assert.equal(project.authorEmail, "4+owner@users.noreply.github.com");
    assert.equal(project.baseSha, base.baseSha);
    assert.equal(project.baseId, base.baseId);
  });
  await mockedFetch([{ body: { private: false, permissions: { push: true } } }], async calls => {
    await assert.rejects(checkGitProject({ owner: "owner", name: "blog" }), /私有仓库/);
    assert.equal(calls.length, 1);
  });
});

test("first publish accepts an empty target but stops if one appears", async () => {
  await mockedFetch([{ body: { targets: {} } }], () => confirmProduction({}));
  await mockedFetch(live(), async () => assert.rejects(confirmProduction({}), /正式部署/));
  await mockedFetch([{ body: {} }], async () => assert.rejects(confirmProduction({}), /无法读取/));
});

test("deployment request uses Git snapshot and does not request production", async () => {
  await mockedFetch([{ body: previewBuild }], async calls => {
    const preview = await createGitPreview({ repoId: "7", projectName: "blog", sha, branch: "blog-publish-example" });
    assert.equal(preview.url, "https://blog-preview.vercel.app");
    const payload = JSON.parse(calls[0].init.body);
    assert.deepEqual(payload.gitSource, { type: "github", repoId: "7", sha, ref: "blog-publish-example" });
    assert.equal(payload.target, undefined);
    assert.equal(payload.files, undefined);
  });
});

test("preview errors stop before promotion", async () => {
  await mockedFetch([{ body: { id: "dpl_test", readyState: "ERROR" } }], async calls => {
    await assert.rejects(createGitPreview({ repoId: "7", projectName: "blog", sha: "abc", branch: "preview" }), /构建失败/);
    assert.equal(calls.length, 1);
  });
});

test("promotion verifies the production deployment ID", async () => {
  await mockedFetch([
    { body: previewBuild },
    { body: productionBuild },
    ...live(),
    { body: {} },
    ...live("dpl_production", sha),
  ], async calls => {
    assert.equal(await promoteGitPreview("dpl_test", sha, base), productionBuild.id);
    assert.deepEqual(JSON.parse(calls[1].init.body), { deploymentId: "dpl_test", name: "blog", target: "production", autoAssignCustomDomains: false });
    assert.match(calls[3].url, /\/promote\/dpl_production/);
    assert.equal(calls[3].init.body, "{}");
    assert.match(calls[4].url, /\/projects\/project/);
    assert.equal(calls.length, 5);
  });
});

test("failed production rebuild keeps the current production domain", async () => {
  await mockedFetch([
    { body: previewBuild },
    { body: { id: "dpl_failed", readyState: "ERROR", target: "production" } },
  ], async calls => {
    await assert.rejects(promoteGitPreview("dpl_test", sha, base), /正式构建失败/);
    assert.equal(calls.length, 2);
  });
});

test("changed deployment or commit stops the release before promotion", async () => {
  for (const state of [live("other"), live(base.baseId, sha)]) {
    await mockedFetch([...state], async () => assert.rejects(confirmProduction(base), /正式部署/));
    await mockedFetch([{ body: previewBuild }, { body: productionBuild }, ...state], async calls => {
      await assert.rejects(promoteGitPreview("dpl_test", sha, base), /正式部署/);
      assert.ok(calls.every(call => !call.url.includes("/promote/")));
    });
  }
});

test("mismatched commit or project cannot pass preview and production checks", async () => {
  for (const override of [
    { gitSource: { sha: base.baseSha } },
    { gitSource: { sha: base.baseSha }, meta: { githubCommitSha: base.baseSha } },
    { projectId: "other" }, { meta: {}, gitSource: {} },
  ]) {
    await mockedFetch([{ body: { ...previewBuild, ...override } }], async () => {
      await assert.rejects(createGitPreview({ repoId: "7", projectName: "blog", sha, branch: "preview" }), /不一致|一致的 Git/);
    });
    await mockedFetch([{ body: previewBuild }, { body: { ...productionBuild, ...override } }], async calls => {
      await assert.rejects(promoteGitPreview("dpl_test", sha, base), /不一致|一致的 Git/);
      assert.equal(calls.length, 2);
    });
  }
});

test("a stale preview snapshot fails even when every response is 200", async () => {
  await mockedFetch(Array.from({ length: 5 }, () => ({ body: { old: true } })), async () => {
    await assert.rejects(checkPreview("https://blog-preview.vercel.app", [], '{"new":true}'), /预览内容/);
  });
});

test("preview login redirects cannot count as a website check", async () => {
  await mockedFetch([{ status: 302, body: {} }], async calls => {
    await assert.rejects(checkPreview("https://blog-preview.vercel.app", []), /预览检查失败/);
    assert.equal(calls[0].init.redirect, "manual");
    assert.equal(calls.length, 1);
  });
});

test("Vercel credentials cannot be sent to another host", async () => {
  await mockedFetch([], async calls => {
    await assert.rejects(vercelRequest("https://example.test/steal"), /无效/);
    assert.equal(calls.length, 0);
  });
});

test("protected preview pages and statistics use a header without following redirects", async () => {
  const previous = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  process.env.VERCEL_AUTOMATION_BYPASS_SECRET = "test-preview-secret";
  try {
    await mockedFetch(Array.from({ length: 6 }, () => ({ body: {} })), async calls => {
      await checkPreview("https://blog-preview.vercel.app", []);
      const response = await fetchPreview("https://blog-preview.vercel.app", "/api/posts/stats?ids=1");
      await response.body.cancel();
      assert.equal(calls.length, 6);
      for (const call of calls) {
        assert.equal(call.init.headers["x-vercel-protection-bypass"], "test-preview-secret");
        assert.equal(call.init.redirect, "manual");
        assert.ok(!call.url.includes("test-preview-secret"));
      }
    });
    await mockedFetch([{ status: 302, body: {} }], async () => {
      await assert.rejects(checkPreview("https://blog-preview.vercel.app", []), /预览检查失败/);
    });
  } finally {
    if (previous === undefined) delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    else process.env.VERCEL_AUTOMATION_BYPASS_SECRET = previous;
  }
});

test("preview credentials cannot leave the deployment host", async () => {
  await mockedFetch([], async calls => {
    for (const url of ["https://example.test", "http://blog-preview.vercel.app", "https://user:pass@blog-preview.vercel.app", "https://blog-preview.vercel.app:8443"]) {
      await assert.rejects(fetchPreview(url, "/"), /无效/);
    }
    await assert.rejects(fetchPreview("https://blog-preview.vercel.app", "https://example.test"), /其他主机/);
    assert.equal(calls.length, 0);
  });
});
