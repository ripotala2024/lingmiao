#!/usr/bin/env node
import fs from "node:fs";
const input = process.argv[2];
if (!input) { console.error("usage: node scripts/release/validate-desktop-candidate.mjs <candidate.json>"); process.exit(2); }
let candidate;
try { candidate = JSON.parse(fs.readFileSync(input, "utf8")); } catch (error) { console.error(`cannot read candidate JSON: ${error.message}`); process.exit(1); }
const failures = [];
const required = (object, key, path) => {
  if (!object || object[key] === undefined || object[key] === null || object[key] === "") { failures.push(`${path} is required`); return false; }
  return true;
};
const isSha = value => typeof value === "string" && /^[A-Fa-f0-9]{7,}$/.test(value);
const isIsoDate = value => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isHash = value => typeof value === "string" && /^[A-Fa-f0-9]{64}$/.test(value);
if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
  failures.push("candidate must be an object");
} else {
  if (candidate.schemaVersion !== "desktop.contracts.v1") failures.push("schemaVersion must be desktop.contracts.v1");
  if (required(candidate, "candidateId", "candidate") && !/^[A-Za-z0-9._-]+$/.test(candidate.candidateId)) failures.push("candidate.candidateId contains unsupported characters");
  if (!["preview", "stable"].includes(candidate.channel)) failures.push("candidate.channel must be preview or stable");
  if (!isIsoDate(candidate.createdAt)) failures.push("candidate.createdAt must be an ISO date-time");
  for (const producer of ["app", "cloudcli", "harness"]) {
    if (!candidate.producerShas || !isSha(candidate.producerShas[producer])) failures.push(`candidate.producerShas.${producer} must be a commit SHA`);
  }
  if (!Array.isArray(candidate.components) || candidate.components.length === 0) {
    failures.push("candidate.components must contain at least one manifest");
  } else candidate.components.forEach((manifest, index) => {
    const path = `candidate.components[${index}]`;
    if (!manifest || typeof manifest !== "object") { failures.push(`${path} must be an object`); return; }
    if (manifest.schemaVersion !== "desktop.contracts.v1") failures.push(`${path}.schemaVersion must be desktop.contracts.v1`);
    for (const key of ["component", "version", "channel", "platform", "architecture", "source", "rollbackSlot"]) required(manifest, key, path);
    if (!["preview", "stable"].includes(manifest.channel)) failures.push(`${path}.channel must be preview or stable`);
    if (!isHash(manifest.sha256)) failures.push(`${path}.sha256 must be a 64-character hex digest`);
    if (!Array.isArray(manifest.capabilities)) failures.push(`${path}.capabilities must be an array`);
  });
}
if (failures.length > 0) { console.error(JSON.stringify({ ok: false, failures }, null, 2)); process.exit(1); }
console.log(JSON.stringify({ ok: true, schemaVersion: candidate.schemaVersion, candidateId: candidate.candidateId, channel: candidate.channel, componentCount: candidate.components.length }, null, 2));
