// Consistency checker for discussion-map topics: entities, typed links, traces, views.
// CLI: node lint-topic.mjs <topicDir> [--json]   (exit 1 when any error)
// Module: import { lintTopic, ENTITY_TYPES, ENTITY_STATUSES, RELATIONS, VIEWS } from './lint-topic.mjs'

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ENTITY_TYPES = ['service', 'datastore', 'queue', 'external', 'actor', 'decision', 'requirement', 'risk', 'milestone', 'flow', 'topic'];
export const ENTITY_STATUSES = ['proposed', 'pending', 'decided', 'deprecated', 'done'];
export const RELATIONS = ['related', 'sameEntity', 'dependsOn', 'implements', 'blocks', 'owns', 'decides', 'tests', 'partOf'];
export const VIEWS = ['mind', 'flow', 'arch', 'roadmap', 'erd'];

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function asNodeList(nodes) {
  if (Array.isArray(nodes)) return nodes;
  if (nodes && typeof nodes === 'object') return Object.keys(nodes).map((k) => ({ id: k, ...nodes[k] }));
  return [];
}

export function collectNodes(topicDir) {
  const out = [];
  const data = readJson(path.join(topicDir, 'data.json'), null);
  if (data && data.tree) {
    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (typeof n.id === 'string') out.push({ view: 'mind', nodeId: n.id, entity: n.entity || null, label: n.label || '' });
      for (const c of n.children || []) walk(c);
    })(data.tree);
  }
  const flow = readJson(path.join(topicDir, 'flow.json'), null);
  for (const n of asNodeList(flow && flow.nodes)) {
    if (typeof n.id === 'string') out.push({ view: 'flow', nodeId: n.id, entity: n.entity || null, label: n.label || '' });
  }
  const arch = readJson(path.join(topicDir, 'arch.json'), null);
  for (const n of asNodeList(arch && arch.nodes)) {
    if (typeof n.id === 'string') out.push({ view: 'arch', nodeId: n.id, entity: n.entity || null, label: n.label || '' });
  }
  const roadmap = readJson(path.join(topicDir, 'roadmap.json'), null);
  for (const list of [roadmap && roadmap.items, roadmap && roadmap.milestones]) {
    for (const n of asNodeList(list)) {
      if (typeof n.id === 'string') out.push({ view: 'roadmap', nodeId: n.id, entity: n.entity || null, label: n.label || '' });
    }
  }
  const erd = readJson(path.join(topicDir, 'erd.json'), null);
  for (const n of asNodeList(erd && erd.tables)) {
    if (typeof n.id === 'string') out.push({ view: 'erd', nodeId: n.id, entity: n.entity || null, label: n.label || '' });
  }
  return out;
}

export function lintTopic(topicDir) {
  const issues = [];
  const entities = readJson(path.join(topicDir, 'entities.json'), { entities: {} });
  const entityMap = entities && entities.entities && typeof entities.entities === 'object' ? entities.entities : entities || {};
  const linksDoc = readJson(path.join(topicDir, 'links.json'), { links: [] });
  const links = linksDoc && Array.isArray(linksDoc.links) ? linksDoc.links : [];
  const nodes = collectNodes(topicDir);
  const nodeKey = new Set(nodes.map((n) => n.view + ':' + n.nodeId));
  const referenced = new Set();

  for (const n of nodes) {
    if (!n.entity) continue;
    referenced.add(n.entity);
    if (!entityMap[n.entity]) {
      issues.push({ severity: 'error', code: 'missing-entity', view: n.view, nodeId: n.nodeId, entityId: n.entity,
        message: `node ${n.view}:${n.nodeId} references missing entity ${n.entity}` });
    }
  }
  for (const [id, e] of Object.entries(entityMap)) {
    if (e.type && !ENTITY_TYPES.includes(e.type)) {
      issues.push({ severity: 'warning', code: 'unknown-type', entityId: id, message: `entity ${id} has unknown type "${e.type}"` });
    }
    if (e.status && !ENTITY_STATUSES.includes(e.status)) {
      issues.push({ severity: 'warning', code: 'unknown-status', entityId: id, message: `entity ${id} has unknown status "${e.status}"` });
    }
    if (!referenced.has(id)) {
      issues.push({ severity: 'warning', code: 'orphan-entity', entityId: id, message: `entity ${id} is not referenced by any view node` });
    }
  }

  const entityOfKey = new Map(nodes.map((n) => [n.view + ':' + n.nodeId, n.entity || null]));
  const covered = new Set();
  for (const link of links) {
    const rel = link.relation;
    if (!RELATIONS.includes(rel)) {
      issues.push({ severity: 'warning', code: 'unknown-relation', linkId: link.id, message: `link ${link.id} has unknown relation "${rel}"` });
    }
    for (const endName of ['from', 'to']) {
      const end = link[endName];
      if (!end || !VIEWS.includes(end.view)) {
        issues.push({ severity: 'error', code: 'dangling-link', linkId: link.id, message: `link ${link.id} ${endName} has unknown view` });
        continue;
      }
      if (end.node === null || end.node === undefined) continue;
      const key = end.view + ':' + end.node;
      if (!nodeKey.has(key)) {
        issues.push({ severity: 'error', code: 'dangling-link', linkId: link.id, message: `link ${link.id} ${endName} points to missing node ${key}` });
      }
    }
    const aEntity = link.from && entityOfKey.get(link.from.view + ':' + link.from.node);
    const bEntity = link.to && entityOfKey.get(link.to.view + ':' + link.to.node);
    if (rel === 'sameEntity' && (!aEntity || !bEntity || aEntity !== bEntity)) {
      issues.push({ severity: 'warning', code: 'same-entity-mismatch', linkId: link.id,
        message: `link ${link.id} is sameEntity but endpoints do not share one entity` });
    }
    if (rel === 'implements' || rel === 'tests') {
      if (aEntity) covered.add(aEntity);
      if (bEntity) covered.add(bEntity);
    }
  }

  let requirementsTotal = 0;
  let requirementsCovered = 0;
  let openDecisions = 0;
  for (const [id, e] of Object.entries(entityMap)) {
    if (e.type === 'requirement') {
      requirementsTotal++;
      if (covered.has(id)) requirementsCovered++;
      else issues.push({ severity: 'warning', code: 'trace-gap', entityId: id, message: `requirement ${id} has no implements/tests link` });
    }
    if (e.type === 'decision' && e.status !== 'decided' && e.status !== 'deprecated') {
      openDecisions++;
      issues.push({ severity: 'info', code: 'open-decision', entityId: id, message: `decision ${id} is not decided (status: ${e.status || 'unset'})` });
    }
  }

  const summary = {
    entities: Object.keys(entityMap).length,
    nodes: nodes.length,
    links: links.length,
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
    info: issues.filter((i) => i.severity === 'info').length,
    requirementsTotal,
    requirementsCovered,
    openDecisions,
  };
  return { ok: summary.errors === 0 && summary.warnings === 0, summary, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: node lint-topic.mjs <topicDir> [--json]'); process.exit(2); }
  const report = lintTopic(path.resolve(dir));
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`lint: ${report.ok ? 'OK' : 'ISSUES'} · entities=${report.summary.entities} nodes=${report.summary.nodes} links=${report.summary.links} requirements=${report.summary.requirementsCovered}/${report.summary.requirementsTotal} openDecisions=${report.summary.openDecisions}`);
    for (const i of report.issues) console.log(`[${i.severity}] ${i.code}: ${i.message}`);
  }
  process.exit(report.ok ? 0 : 1);
}
