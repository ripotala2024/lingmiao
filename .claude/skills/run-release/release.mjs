#!/usr/bin/env node
// 灵妙 本地发版驱动。全流程：bump → commit → push tag（触发 CI）→ 跟踪构建
// → 下载 win/mac 产物 → ossutil 上传 → 生成 CHANGELOG → 钉钉通知。
//
// 安全默认：所有有副作用的子命令默认 DRY-RUN，加 --execute 才真正执行。
//
// 已核实的关键事实（勿凭记忆改动）：
//   - 仓库 origin=ripotala2024/lingmiao，但有 upstream 遥控；gh 默认会误选
//     upstream，故所有 gh 调用必须显式 -R REPO。
//   - CI verify-version 要求 tag(去v) 同时等于 package.json /
//     src-tauri/tauri.conf.json / src-tauri/Cargo.toml 三处版本。
//   - 触发：push 形如 v0.4.4-fix.1 的 tag（workflow 正则含 -*）。
//   - 产物：Release 上 8 个文件，命名 `灵妙_{版本}_{arch}.{ext}`。
//     win=exe/msi，mac=dmg，linux=deb/rpm。
//   - OSS：oss://website.lingmiaoai.com 是 CDN 域名，真实 bucket 为
//     oss://lingmiao-website，上传前缀 app/{版本}/。
//
// 用法：node release.mjs <plan|bump|tag|track|download|upload|changelog|notify|all> [版本] [--execute]

import { execFileSync, execSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import crypto from "node:crypto";

const SKILL_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SKILL_DIR, "../../..");
const REPO = "ripotala2024/lingmiao";
const OSS_BUCKET = "oss://lingmiao-website";
const OSS_PREFIX = "app";
const PRODUCT = "灵妙";
const CDN_BASE = "https://website.lingmiaoai.com";
const DIST = join(ROOT, "dist-release");

const args = process.argv.slice(2);
const cmd = args[0];
const version = args[1] && !args[1].startsWith("--") ? args[1] : undefined;
const EXECUTE = args.includes("--execute");
const optVal = (flag, def) => { const i = args.indexOf(flag); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const log = (...a) => console.log(...a);
const dry = (m) => log(`  [dry-run] ${m}  （加 --execute 真正执行）`);
const act = (m) => log(`  [execute] ${m}`);
const sh = (c, opts = {}) => execSync(c, { cwd: ROOT, encoding: "utf8", ...opts }).trim();
const gh = (a) => execFileSync("gh", [...a, "-R", REPO], { cwd: ROOT, encoding: "utf8" });

const VF = {
  pkg: join(ROOT, "package.json"),
  tauri: join(ROOT, "src-tauri/tauri.conf.json"),
  cargo: join(ROOT, "src-tauri/Cargo.toml"),
};
function readVersions() {
  return {
    pkg: JSON.parse(readFileSync(VF.pkg, "utf8")).version,
    tauri: JSON.parse(readFileSync(VF.tauri, "utf8")).version,
    cargo: readFileSync(VF.cargo, "utf8").match(/^version\s*=\s*"([^"]+)"/m)?.[1],
  };
}
// 本地发版号形如 0.4.4-1（纯数字预发布号）。注意：预发布标识符必须纯数字，
// 否则 Windows MSI(WiX) 打包会报 "pre-release identifier must be numeric-only"。
const baseVersion = (v) => v.replace(/-\d+$/, "");
const isValid = (v) => /^\d+\.\d+\.\d+(-\d+)?$/.test(v);

// ---------- plan ----------
function cmdPlan() {
  const cur = readVersions();
  log(`当前版本：package.json=${cur.pkg} tauri=${cur.tauri} Cargo=${cur.cargo}`);
  const base = optVal("--base", baseVersion(cur.pkg));
  let maxN = 0;
  for (const t of sh("git tag --list").split("\n")) {
    const m = t.match(new RegExp(`^v${base.replace(/\./g, "\\.")}-(\\d+)$`));
    if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
  }
  const next = `${base}-${maxN + 1}`;
  log(`上游基线：${base}    已有最大修订号：${maxN}`);
  log(`==> 建议下一个本地发版版本：${next}（tag: v${next}）`);
  log(`下一步：node release.mjs bump ${next} --execute`);
  return next;
}

// ---------- bump ----------
function cmdBump(v) {
  if (!v) throw new Error("用法：bump <版本>，如 bump 0.4.4-1");
  if (!isValid(v)) throw new Error(`版本格式错误：${v}（应形如 0.4.4-1，预发布号须纯数字，否则 Windows MSI 打包失败）`);
  const st = sh("git status --porcelain");
  if (st) log("⚠️  工作区有未提交改动，bump 只会提交版本文件：\n" + st + "\n");
  log(`将把三处版本号改为 ${v}`);
  if (!EXECUTE) { dry("写版本文件 + git commit"); return; }
  act("写 package.json / tauri.conf.json / Cargo.toml");
  const pkg = JSON.parse(readFileSync(VF.pkg, "utf8")); pkg.version = v;
  writeFileSync(VF.pkg, JSON.stringify(pkg, null, 2) + "\n");
  const tauri = JSON.parse(readFileSync(VF.tauri, "utf8")); tauri.version = v;
  writeFileSync(VF.tauri, JSON.stringify(tauri, null, 2) + "\n");
  writeFileSync(VF.cargo, readFileSync(VF.cargo, "utf8").replace(/^version\s*=\s*"[^"]+"/m, `version = "${v}"`));
  try { act("cargo update -p lingmiao 同步 Cargo.lock"); sh(`cargo update -p lingmiao --precise ${v}`, { cwd: join(ROOT, "src-tauri") }); }
  catch { log("  （cargo update 跳过，build 时会自动更新 lock）"); }
  act("git add + commit");
  sh("git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock");
  execFileSync("git", ["commit", "-m", `chore(release): bump version to ${v}`], { cwd: ROOT, stdio: "inherit" });
  log(`✅ 已提交。下一步：node release.mjs tag ${v} --execute`);
}

// ---------- tag ----------
function cmdTag(v) {
  if (!v) throw new Error("用法：tag <版本>");
  const cur = readVersions();
  if (cur.pkg !== v || cur.tauri !== v || cur.cargo !== v)
    throw new Error(`版本文件与 ${v} 不一致（pkg=${cur.pkg} tauri=${cur.tauri} cargo=${cur.cargo}），先 bump`);
  const tag = `v${v}`;
  log(`将创建并推送 tag ${tag} → 触发 release-desktop 工作流`);
  if (!EXECUTE) { dry(`git tag ${tag} && git push origin HEAD && git push origin ${tag}`); return; }
  act("推送当前分支提交"); execFileSync("git", ["push", "origin", "HEAD"], { cwd: ROOT, stdio: "inherit" });
  act(`git tag ${tag}`); sh(`git tag ${tag}`);
  act(`git push origin ${tag}`); execFileSync("git", ["push", "origin", tag], { cwd: ROOT, stdio: "inherit" });
  log(`✅ 已推送 ${tag}。下一步：node release.mjs track ${v}`);
}

// ---------- track（只读） ----------
async function cmdTrack(v) {
  if (!v) throw new Error("用法：track <版本>");
  const tag = `v${v}`;
  log(`跟踪 tag ${tag} 的构建（每 30s 轮询，只读）…`);
  for (let i = 0; i < 240; i++) {
    let runs;
    try { runs = JSON.parse(gh(["run", "list", "--workflow=release-desktop.yml", "--branch", tag, "--json", "databaseId,status,conclusion,displayTitle"])); }
    catch (e) { log("  gh 查询失败，重试…", e.message.split("\n")[0]); await sleep(30000); continue; }
    if (!runs.length) { log(`  暂无 ${tag} 的运行记录，等待 CI 排队…`); await sleep(30000); continue; }
    const r = runs[0];
    log(`  run #${r.databaseId} status=${r.status} conclusion=${r.conclusion ?? "-"}`);
    if (r.status === "completed") {
      if (r.conclusion === "success") { log(`✅ 构建成功。下一步：node release.mjs download ${v}`); return; }
      throw new Error(`❌ 构建结束但结论=${r.conclusion}，查看：gh run view ${r.databaseId} -R ${REPO} --log-failed`);
    }
    await sleep(30000);
  }
  throw new Error("跟踪超时（>2h）");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- download ----------
function cmdDownload(v) {
  if (!v) throw new Error("用法：download <版本>");
  const tag = `v${v}`;
  mkdirSync(DIST, { recursive: true });
  log(`从 Release ${tag} 下载 win/mac 产物到 ${DIST}`);
  // 用 API 拿真实文件名（含中文），gh release download 的 pattern 对中文不友好，故逐个下载
  const assets = JSON.parse(gh(["release", "view", tag, "--json", "assets"])).assets.map((a) => a.name);
  const want = assets.filter((n) => /\.(dmg|exe|msi)$/i.test(n)); // win=exe/msi mac=dmg
  log(`  Release 共 ${assets.length} 个产物，win/mac 目标 ${want.length} 个：`);
  want.forEach((n) => log("   - " + n));
  if (!EXECUTE) { dry(`gh release download ${tag} 下载上述文件`); return; }
  for (const name of want) {
    act("下载 " + name);
    execFileSync("gh", ["release", "download", tag, "-R", REPO, "-p", name, "-D", DIST, "--clobber"], { cwd: ROOT, stdio: "inherit" });
  }
  log(`✅ 已下载到 ${DIST}。下一步：node release.mjs upload ${v} --execute`);
}

// ---------- upload ----------
function platformOf(name) {
  if (/\.dmg$/i.test(name)) return /aarch64|arm64/i.test(name) ? "macOS-arm64" : "macOS-x64";
  if (/\.(exe|msi)$/i.test(name)) return /arm64/i.test(name) ? "Windows-arm64" : "Windows-x64";
  return "unknown";
}
// 面向用户的下载标签：Windows 有 exe+msi 两个同平台包，label 必须带安装类型区分，
// 否则钉钉/发版说明里出现两个同名「Windows-x64」看不出差别。OSS key 仍用 platformOf
// （文件名自带 .exe/.msi 扩展名，天然不冲突）。
function displayLabel(name) {
  const plat = platformOf(name);
  if (/\.exe$/i.test(name)) return `${plat} (exe 安装程序)`;
  if (/\.msi$/i.test(name)) return `${plat} (msi 安装包)`;
  return plat; // dmg：每平台仅一个，无需再区分
}
function localFiles(v) {
  if (!existsSync(DIST)) return [];
  // 必须按版本号过滤：dist-release 会残留历次发版的产物，若不过滤，
  // 旧版文件（如 _0.4.4-1_x64.dmg）会和本版同平台文件映射到相同 label/OSS key，
  // 导致上传件数翻倍、下载表/钉钉通知每个平台重复出现。文件名形如 _{v}_xxx.ext。
  return readdirSync(DIST).filter(
    (n) => /\.(dmg|exe|msi)$/i.test(n) && n.includes(`_${v}_`)
  );
}
function ossKey(v, name) {
  const ext = name.split(".").pop();
  return `${OSS_PREFIX}/${v}/${PRODUCT}APP-${v}-${platformOf(name)}.${ext}`;
}
function cmdUpload(v) {
  if (!v) throw new Error("用法：upload <版本>");
  const files = localFiles(v);
  if (!files.length) throw new Error(`${DIST} 下没有 win/mac 产物，先 download ${v}`);
  log(`将上传 ${files.length} 个文件到 ${OSS_BUCKET}/${OSS_PREFIX}/${v}/`);
  const mapping = files.map((n) => ({ local: join(DIST, n), key: ossKey(v, n), url: `${CDN_BASE}/${ossKey(v, n)}` }));
  mapping.forEach((m) => log(`   ${m.local.split("/").pop()}\n     → ${OSS_BUCKET}/${m.key}\n     → ${m.url}`));
  if (!EXECUTE) { dry("ossutil cp 上述文件"); return mapping; }
  for (const m of mapping) {
    act("ossutil cp " + m.key);
    execFileSync("ossutil", ["cp", "-f", m.local, `${OSS_BUCKET}/${m.key}`], { cwd: ROOT, stdio: "inherit" });
  }
  log(`✅ 已上传。下一步：node release.mjs changelog ${v} --execute`);
  return mapping;
}

// ---------- changelog ----------
function downloadTable(v) {
  const files = localFiles(v);
  const mapping = files.map((n) => ({ platform: displayLabel(n), url: `${CDN_BASE}/${ossKey(v, n)}` }));
  mapping.sort((a, b) => a.platform.localeCompare(b.platform));
  return mapping;
}
const NOTES_PLACEHOLDER = "<!-- 在此用人话写本版更新说明；notify 会读这段发到钉钉。未填写则拒发。 -->";
const notesPath = (v) => join(ROOT, "docs/releases", `${v}.md`);

// 从 docs/releases/{v}.md 的「## 更新说明」段读回人工写的内容。
// 返回 null 表示：文件不存在 / 段落缺失 / 仍是占位符（视为未填写）。
function readNotesFromFile(v) {
  const p = notesPath(v);
  if (!existsSync(p)) return null;
  const md = readFileSync(p, "utf8");
  const m = md.match(/##\s*更新说明\s*\n([\s\S]*?)(?:\n##\s|\n?$)/);
  if (!m) return null;
  let body = m[1].trim();
  if (!body || body.includes(NOTES_PLACEHOLDER)) return null;
  return body;
}

// 说明：仓库根的 CHANGELOG.md 是「滚动式开发流水账」（# Changelog + 扁平 bullet，
// 无版本分段、无下载链接），不要往里塞发版下载信息以免破坏其格式。
// 带下载地址的发版说明是独立产物，写到 docs/releases/{版本}.md。
//
// 更新说明由人工撰写（不从 git 提交/Release body 自动生成）：changelog 只写出
// 占位符骨架，你在文件里用人话补「## 更新说明」段，notify 再读回这段发钉钉。
// 重跑 changelog 若文件已存在且已填写过说明，会保留你写的内容、只刷新下载表。
function cmdChangelog(v) {
  if (!v) throw new Error("用法：changelog <版本>");
  const date = new Date().toISOString().slice(0, 10);
  const dl = downloadTable(v);
  const existingNotes = readNotesFromFile(v); // 保留已写内容
  const notesBlock = existingNotes ? existingNotes : NOTES_PLACEHOLDER;
  let md = `# 灵妙 ${v}\n\n发布日期：${date}　基线：${baseVersion(v)}\n\n`;
  md += `## 更新说明\n\n${notesBlock}\n\n`;
  md += `## 下载\n\n`;
  if (dl.length) { md += `| 平台 | 下载地址 |\n| --- | --- |\n`; for (const d of dl) md += `| ${d.platform} | ${d.url} |\n`; }
  else md += `_（尚无本地产物，先 download/upload）_\n`;
  md += "\n";
  const path = notesPath(v);
  log(`将写入 ${path.replace(ROOT + "/", "")}（含 ${dl.length} 个下载链接）：\n`);
  log(md);
  if (!existingNotes) log(`⚠️  「## 更新说明」还是占位符——写完后请用人话补上，notify 才能发。\n`);
  if (!EXECUTE) { dry(`写 docs/releases/${v}.md`); return md; }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, md);
  log(`✅ 已写 ${path}`);
  if (!existingNotes) log(`👉 现在编辑该文件的「## 更新说明」段用人话写更新内容，再跑 notify ${v} --execute`);
  else log(`下一步：node release.mjs notify ${v} --execute`);
  return md;
}

// ---------- notify（钉钉） ----------
function loadEnv() {
  const p = join(ROOT, ".env");
  if (!existsSync(p)) throw new Error(".env 不存在，请复制 .env.example 为 .env 并填 DINGTALK_WEBHOOK");
  const env = {};
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}
function signedUrl(webhook, secret) {
  if (!secret) return webhook;
  const ts = Date.now();
  const sign = crypto.createHmac("sha256", secret).update(`${ts}\n${secret}`).digest("base64");
  const sep = webhook.includes("?") ? "&" : "?";
  return `${webhook}${sep}timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
}
async function cmdNotify(v) {
  if (!v) throw new Error("用法：notify <版本>");
  const env = loadEnv();
  if (!env.DINGTALK_WEBHOOK) throw new Error(".env 里缺 DINGTALK_WEBHOOK");
  const dl = downloadTable(v);
  const notes = readNotesFromFile(v);
  if (!notes) throw new Error(
    `更新说明未填写。请先跑 changelog ${v} --execute 生成 docs/releases/${v}.md，` +
    `再编辑其中「## 更新说明」段用人话写清本版更新，然后重跑 notify。`);
  let text = `## 灵妙 ${v} 已发布\n\n`;
  text += notes + "\n\n";
  text += `### 下载地址\n`;
  for (const d of dl) text += `- [${d.platform}](${d.url})\n`;
  const payload = { msgtype: "markdown", markdown: { title: `灵妙 ${v} 发布`, text } };
  const url = signedUrl(env.DINGTALK_WEBHOOK, env.DINGTALK_SECRET);
  log("将发送钉钉 markdown 消息：\n" + text);
  if (!EXECUTE) { dry(`POST ${env.DINGTALK_WEBHOOK.replace(/access_token=[^&]+/, "access_token=***")}`); return; }
  act("POST 钉钉 webhook");
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const j = await res.json();
  if (j.errcode !== 0) throw new Error(`钉钉返回错误：${JSON.stringify(j)}`);
  log("✅ 钉钉通知已发送。");
}

// ---------- all ----------
// 注意：all 走到 changelog 为止就停。更新说明需人工撰写，notify 依赖它，
// 不能在同一条命令里自动接上——否则会因说明未填写被 notify 的守卫拦下。
async function cmdAll(v) {
  if (!v) throw new Error("用法：all <版本>");
  log("=== all：tag → track → download → upload → changelog（notify 需人工写说明后单独跑）===\n");
  cmdTag(v); log("");
  if (EXECUTE) { await cmdTrack(v); log(""); }
  else log("  [dry-run] 跳过 track（真跑时会轮询 CI 直到完成）\n");
  cmdDownload(v); log("");
  cmdUpload(v); log("");
  cmdChangelog(v); log("");
  const hasNotes = readNotesFromFile(v);
  log("=== all 到此为止 ===");
  if (hasNotes) log(`更新说明已存在。最后一步：node release.mjs notify ${v} --execute`);
  else log(`👉 请编辑 docs/releases/${v}.md 的「## 更新说明」段用人话写更新内容，再跑 notify ${v} --execute`);
}

// ---------- 入口 ----------
const HELP = `灵妙 发版驱动（默认 dry-run，加 --execute 真跑）
  plan [--base X.Y.Z]   计算下一个 -fix.N 版本
  bump <版本>           写三处版本号 + commit
  tag <版本>            打 tag 并 push（触发 CI）
  track <版本>          跟踪 CI 至结束（只读）
  download <版本>       下载 win/mac 产物 → dist-release/
  upload <版本>         ossutil 上传到 ${OSS_BUCKET}/${OSS_PREFIX}/{版本}/
  changelog <版本>      生成/更新 CHANGELOG.md
  notify <版本>         发钉钉通知（读 .env）
  all <版本>            串起 tag..notify`;

(async () => {
  try {
    switch (cmd) {
      case "plan": cmdPlan(); break;
      case "bump": cmdBump(version); break;
      case "tag": cmdTag(version); break;
      case "track": await cmdTrack(version); break;
      case "download": cmdDownload(version); break;
      case "upload": cmdUpload(version); break;
      case "changelog": cmdChangelog(version); break;
      case "notify": await cmdNotify(version); break;
      case "all": await cmdAll(version); break;
      default: log(HELP); process.exit(cmd ? 1 : 0);
    }
  } catch (e) {
    console.error("✖ " + e.message);
    process.exit(1);
  }
})();
